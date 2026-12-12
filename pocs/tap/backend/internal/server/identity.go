package server

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"fmt"
	"math/big"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"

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

var e164 = regexp.MustCompile(`^\+[1-9][0-9]{7,14}$`)

const (
	otpTTL         = 5 * time.Minute
	otpMaxAttempts = 5 // wrong guesses per phone per window
	otpMaxStarts   = 5 // codes per phone per window
	otpCooldown    = 30 * time.Second
	otpWindow      = time.Hour
)

func (s *Server) phoneHash(phone string) string {
	m := hmac.New(sha256.New, s.cfg.PhoneSalt)
	m.Write([]byte(phone))
	return hex.EncodeToString(m.Sum(nil))
}

func (s *Server) handleOTPStart(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Phone string `json:"phone"`
	}
	if err := decode(r, &req); err != nil {
		writeErr(w, err)
		return
	}
	if !e164.MatchString(req.Phone) {
		writeErr(w, fail(400, "bad_phone", "phone must be E.164, like +13145550123"))
		return
	}
	n, _ := rand.Int(rand.Reader, big.NewInt(1_000_000))
	code := fmt.Sprintf("%06d", n.Int64())
	if err := s.startOTP(req.Phone, code); err != nil {
		writeErr(w, err)
		return
	}
	resp := map[string]any{"sent": true}
	switch {
	case s.cfg.DevOTP:
		resp["dev_code"] = code // no SMS in dev or preview: hand the code back
	case s.cfg.SMS != nil:
		if err := s.cfg.SMS.Send(r.Context(), req.Phone, fmt.Sprintf("Your Tap code is %s", code)); err != nil {
			s.cfg.Logf("sms to %s…: %v", req.Phone[:4], err)
			writeErr(w, fail(502, "sms_failed", "couldn't send the code; try again shortly"))
			return
		}
	default:
		s.cfg.Logf("otp for %s… issued but no SMS provider is configured", req.Phone[:4])
	}
	writeJSON(w, 200, resp)
}

func (s *Server) handleOTPVerify(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Phone       string `json:"phone"`
		Code        string `json:"code"`
		DisplayName string `json:"display_name"`
		PhotoURL    string `json:"photo_url"`
	}
	if err := decode(r, &req); err != nil {
		writeErr(w, err)
		return
	}
	// Validate a new account's name before the code is consumed, so a
	// rejected name doesn't cost the user a fresh SMS.
	var exists bool
	if err := s.st.Tx(func(tx store.Tx) error {
		_, exists = tx.UserByPhone(s.phoneHash(req.Phone))
		return nil
	}); err != nil {
		writeErr(w, err)
		return
	}
	if name := strings.TrimSpace(req.DisplayName); !exists && (name == "" || len(name) > 40) {
		writeErr(w, fail(400, "bad_name", "new accounts need a display name of 1–40 characters"))
		return
	}
	if err := s.checkOTP(req.Phone, req.Code); err != nil {
		writeErr(w, err)
		return
	}
	now := s.cfg.Now()
	token := "tok_" + randomB64(32)
	var user store.User
	err := s.st.Tx(func(tx store.Tx) error {
		u, ok := tx.UserByPhone(s.phoneHash(req.Phone))
		if !ok {
			name := strings.TrimSpace(req.DisplayName)
			if name == "" || len(name) > 40 {
				return fail(400, "bad_name", "new accounts need a display name of 1–40 characters")
			}
			u = store.User{ID: newID("usr_"), DisplayName: name, PhotoURL: req.PhotoURL, PhoneHash: s.phoneHash(req.Phone), CreatedAt: now}
			tx.PutUser(u)
		}
		tx.PutSession(token, u.ID, now.Add(s.cfg.SessionTTL))
		user = u
		return nil
	})
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"token": token, "user": user})
}

// Sign-in codes live in the store so any instance can verify a code another
// one issued. Per phone, wrong guesses carry over between codes, so a new
// code never buys fresh guesses; starts are capped and spaced so nobody can
// farm codes or flood a victim with SMS.

func (s *Server) codeHash(phoneHash, code string) string {
	m := hmac.New(sha256.New, s.cfg.PhoneSalt)
	m.Write([]byte("otp|" + phoneHash + "|" + code))
	return hex.EncodeToString(m.Sum(nil))
}

func (s *Server) startOTP(phone, code string) error {
	now := s.cfg.Now()
	h := s.phoneHash(phone)
	return s.st.Tx(func(tx store.Tx) error {
		e, ok := tx.OTP(h)
		if !ok || now.Sub(e.Window) > otpWindow {
			e = store.OTP{PhoneHash: h, Window: now}
		}
		switch {
		case e.Attempts >= otpMaxAttempts:
			return fail(429, "otp_locked", "too many attempts; try again in an hour")
		case e.Starts >= otpMaxStarts:
			return fail(429, "otp_limit", "too many codes requested; try again in an hour")
		case !e.LastStart.IsZero() && now.Sub(e.LastStart) < otpCooldown:
			return fail(429, "otp_cooldown", "wait %s before requesting another code", otpCooldown)
		}
		e.CodeHash, e.Expires, e.LastStart = s.codeHash(h, code), now.Add(otpTTL), now
		e.Starts++
		tx.PutOTP(e)
		return nil
	})
}

func (s *Server) checkOTP(phone, code string) error {
	now := s.cfg.Now()
	h := s.phoneHash(phone)
	var wrong bool
	err := s.st.Tx(func(tx store.Tx) error {
		wrong = false
		e, ok := tx.OTP(h)
		if !ok || e.CodeHash == "" || now.After(e.Expires) {
			return fail(400, "otp_expired", "request a new code")
		}
		if e.Attempts >= otpMaxAttempts {
			return fail(429, "otp_locked", "too many attempts; try again in an hour")
		}
		if subtle.ConstantTimeCompare([]byte(e.CodeHash), []byte(s.codeHash(h, code))) != 1 {
			e.Attempts++
			tx.PutOTP(e)
			wrong = true // commit the attempt, then report it
			return nil
		}
		// Spend the code but keep the window, so limits survive a sign-in.
		e.CodeHash = ""
		tx.PutOTP(e)
		return nil
	})
	if err == nil && wrong {
		err = fail(400, "otp_wrong", "wrong code")
	}
	return err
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
	if _, err := protocol.ParsePublicKey(req.PublicKey); err != nil {
		writeErr(w, fail(400, "bad_key", "%v", err))
		return
	}
	if !slices.Contains([]string{"", "ios", "android", "web", "sim"}, req.Platform) {
		writeErr(w, fail(400, "bad_platform", "platform must be ios, android, web or sim"))
		return
	}
	status, err := s.cfg.Attest.Verify(req.PublicKey, req.Attestation)
	if err != nil {
		writeErr(w, fail(403, "attestation_failed", "%v", err))
		return
	}
	d := store.Device{ID: newID("dev_"), UserID: userID, PublicKey: req.PublicKey, AttestStatus: status, CreatedAt: s.cfg.Now(), Platform: req.Platform}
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
		resp = map[string]any{"user": u, "devices": tx.DevicesOf(userID), "connections": conns, "events": tx.EventsOf(userID), "outbreak": tx.GameHistory(userID)}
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
