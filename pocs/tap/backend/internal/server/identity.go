package server

import (
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/rohithIlluri/POC-S/pocs/tap/backend/internal/store"
	"github.com/rohithIlluri/POC-S/pocs/tap/protocol"
)

// AttestVerifier checks that a device key lives in genuine hardware: Apple
// App Attest on iOS, Key Attestation + Play Integrity on Android.
type AttestVerifier interface {
	Verify(publicKey, attestation string) (status string, err error)
}

// DevAttest accepts tokens of the form "dev:<anything>". It stands in for
// the real verifiers, which need Apple and Google credentials.
type DevAttest struct{}

func (DevAttest) Verify(_, attestation string) (string, error) {
	if strings.HasPrefix(attestation, "dev:") {
		return "dev", nil
	}
	return "", fmt.Errorf("unsupported attestation format")
}

// Sign-in is one step: a name and the device key the phone just made. The
// key never leaves the phone (non-extractable WebCrypto, or the Secure
// Enclave / StrongBox in the native apps) and signs every tap, so the
// account is the phone. Tap stores no phone number or email.
//
// The session token is long-lived because the key is the real credential:
// a phone that loses its token has lost the account with it.

func (s *Server) handleCreateAccount(w http.ResponseWriter, r *http.Request) {
	var req struct {
		DisplayName string `json:"display_name"`
		PublicKey   string `json:"public_key"`
		Attestation string `json:"attestation"`
		Platform    string `json:"platform"`
	}
	if err := decode(r, &req); err != nil {
		writeErr(w, err)
		return
	}
	name := strings.TrimSpace(req.DisplayName)
	if name == "" || utf8.RuneCountInString(name) > 40 {
		writeErr(w, fail(400, "bad_name", "your name needs 1–40 characters"))
		return
	}
	d, err := s.newDevice("", req.PublicKey, req.Attestation, req.Platform)
	if err != nil {
		writeErr(w, err)
		return
	}
	now := s.cfg.Now()
	u := store.User{ID: newID("usr_"), DisplayName: name, CreatedAt: now}
	d.UserID = u.ID
	token := "tok_" + randomB64(32)
	if err := s.st.Tx(func(tx store.Tx) error {
		tx.PutUser(u)
		tx.PutDevice(d)
		tx.PutSession(token, u.ID, now.Add(s.cfg.SessionTTL))
		return nil
	}); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 201, map[string]any{"token": token, "user": u, "device_id": d.ID})
}

// newDevice checks a device key and its attestation.
func (s *Server) newDevice(userID, publicKey, attestation, platform string) (store.Device, error) {
	if _, err := protocol.ParsePublicKey(publicKey); err != nil {
		return store.Device{}, fail(400, "bad_key", "%v", err)
	}
	if !slices.Contains([]string{"", "ios", "android", "web", "sim"}, platform) {
		return store.Device{}, fail(400, "bad_platform", "platform must be ios, android, web or sim")
	}
	status, err := s.cfg.Attest.Verify(publicKey, attestation)
	if err != nil {
		return store.Device{}, fail(403, "attestation_failed", "%v", err)
	}
	return store.Device{ID: newID("dev_"), UserID: userID, PublicKey: publicKey, AttestStatus: status, CreatedAt: s.cfg.Now(), Platform: platform}, nil
}

func (s *Server) handleRegisterDevice(w http.ResponseWriter, r *http.Request, userID string) {
	var req struct {
		PublicKey   string `json:"public_key"`
		Attestation string `json:"attestation"`
		Platform    string `json:"platform"`
	}
	if err := decode(r, &req); err != nil {
		writeErr(w, err)
		return
	}
	d, err := s.newDevice(userID, req.PublicKey, req.Attestation, req.Platform)
	if err != nil {
		writeErr(w, err)
		return
	}
	if err := s.st.Tx(func(tx store.Tx) error { tx.PutDevice(d); return nil }); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 201, map[string]string{"device_id": d.ID})
}

func (s *Server) handleMe(w http.ResponseWriter, _ *http.Request, userID string) {
	var resp map[string]any
	if err := s.st.Tx(func(tx store.Tx) error {
		u, _ := tx.User(userID)
		taps := 0
		for _, e := range tx.EdgesOf(userID) {
			taps += e.TapCount
		}
		resp = map[string]any{"user": u, "tap_count": taps, "connections": len(activeOthers(tx, userID))}
		return nil
	}); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, resp)
}

// handleExport returns everything Tap holds about the caller.
func (s *Server) handleExport(w http.ResponseWriter, _ *http.Request, userID string) {
	type conn struct {
		DisplayName string    `json:"display_name"`
		MetAt       time.Time `json:"met_at"`
		TapCount    int       `json:"tap_count"`
		Note        string    `json:"note,omitempty"`
		Status      string    `json:"status"`
	}
	var resp map[string]any
	if err := s.st.Tx(func(tx store.Tx) error {
		u, _ := tx.User(userID)
		var conns []conn
		for _, e := range tx.EdgesOf(userID) {
			other := otherOf(e, userID)
			ou, _ := tx.User(other)
			conns = append(conns, conn{ou.DisplayName, e.CreatedAt, e.TapCount, tx.Meta(userID, other).Note, string(e.Status)})
		}
		radar := map[string]any{"visible": false}
		if p, ok := tx.Presence(userID); ok {
			radar = map[string]any{"visible": true, "area": p.Geohash, "updated_at": p.UpdatedAt}
		}
		resp = map[string]any{"user": u, "devices": tx.DevicesOf(userID), "connections": conns, "events": tx.EventsOf(userID),
			"outbreak": tx.GameHistory(userID), "radar": radar}
		return nil
	}); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, resp)
}

func (s *Server) handleDeleteMe(w http.ResponseWriter, _ *http.Request, userID string) {
	if err := s.st.Tx(func(tx store.Tx) error { tx.DeleteUser(userID); return nil }); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]bool{"deleted": true})
}
