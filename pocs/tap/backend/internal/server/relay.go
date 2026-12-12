package server

import (
	"net/http"
	"time"

	"github.com/rohithIlluri/POC-S/pocs/tap/backend/internal/store"
	"github.com/rohithIlluri/POC-S/pocs/tap/protocol"
)

// The QR channel, for phones whose browser has no short-range radio. Phone A
// shows a QR code holding its nonce and ephemeral key. Phone B scans it, then
// posts its own nonce and key here for A. A long-polls for them, and both
// phones sign and submit claims exactly as over BLE. The relay is transport
// only: claim signatures, nonce, clock and location checks still decide.
//
// Scanning a code on screen proves the phones were in sight of each other,
// but not that they touched, and a live video call can relay a code. That
// is why the server keeps rate limits and blocks, and why the native apps
// add BLE + ultrasonic on top of QR.

const relayWait = 8 * time.Second

func (s *Server) handleRelayPost(w http.ResponseWriter, r *http.Request, userID string) {
	var req struct {
		ToNonce string `json:"to_nonce"`
		Nonce   string `json:"nonce"`
		EphPub  string `json:"eph_pub"`
		Geohash string `json:"geohash"`
	}
	if err := decode(r, &req); err != nil {
		writeErr(w, err)
		return
	}
	if req.ToNonce == "" || req.Nonce == "" || req.EphPub == "" || len(req.EphPub) > 128 {
		writeErr(w, fail(400, "bad_relay", "to_nonce, nonce and eph_pub are required"))
		return
	}
	if req.Geohash != "" && (len(req.Geohash) != 7 || !protocol.IsGeohash(req.Geohash)) {
		writeErr(w, fail(400, "bad_relay", "geohash must be 7 geohash characters"))
		return
	}
	err := s.st.Tx(func(tx store.Tx) error {
		now := s.cfg.Now()
		to, ok := tx.Nonce(req.ToNonce)
		if !ok || to.Used || now.Sub(to.IssuedAt) > s.cfg.NonceTTL {
			return fail(410, "code_expired", "that code has expired; ask them to show a fresh one")
		}
		mine, ok := tx.Nonce(req.Nonce)
		if !ok || mine.Used {
			return fail(400, "nonce_unknown", "fetch a fresh nonce first")
		}
		if err := s.checkDevice(tx, userID, mine.DeviceID); err != nil {
			return err
		}
		if d, _ := tx.Device(to.DeviceID); d.UserID == userID {
			return fail(400, "self_tap", "that's your own code")
		}
		if prev, ok := tx.Relay(req.ToNonce); ok && prev.Nonce != req.Nonce {
			return fail(409, "code_used", "someone else already scanned that code")
		}
		tx.PutRelay(store.Relay{ToNonce: req.ToNonce, FromUser: userID, Nonce: req.Nonce, EphPub: req.EphPub, Geohash: req.Geohash, CreatedAt: now})
		return nil
	})
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]bool{"relayed": true})
}

// handleRelayGet waits up to relayWait for someone to scan the caller's code.
func (s *Server) handleRelayGet(w http.ResponseWriter, r *http.Request, userID string) {
	nonce := r.URL.Query().Get("nonce")
	deadline := time.Now().Add(relayWait)
	for {
		var (
			rel   store.Relay
			found bool
		)
		err := s.st.Tx(func(tx store.Tx) error {
			n, ok := tx.Nonce(nonce)
			if !ok {
				return fail(404, "nonce_unknown", "no such code")
			}
			if err := s.checkDevice(tx, userID, n.DeviceID); err != nil {
				return err
			}
			rel, found = tx.Relay(nonce)
			return nil
		})
		switch {
		case err != nil:
			writeErr(w, err)
			return
		case found:
			writeJSON(w, 200, map[string]any{"scanned": true, "nonce": rel.Nonce, "eph_pub": rel.EphPub, "geohash": rel.Geohash})
			return
		case time.Now().After(deadline):
			writeJSON(w, 200, map[string]bool{"scanned": false})
			return
		}
		select {
		case <-r.Context().Done():
			return
		case <-time.After(250 * time.Millisecond):
		}
	}
}
