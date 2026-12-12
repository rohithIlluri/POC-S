package server

import (
	"math"
	"net/http"
	"slices"
	"time"

	"github.com/rohithIlluri/POC-S/pocs/tap/backend/internal/store"
	"github.com/rohithIlluri/POC-S/pocs/tap/protocol"
)

// The radar: open it and see who else on Tap has theirs open nearby. Tap
// someone; when they tap you back, you're connected, exactly as if your
// phones had touched.
//
// It is fair by design. You are on the radar only while yours is open, and
// you see others only while you are visible. Nobody gets your location:
// presence is the centre of a geohash-8 cell, and others see only "here" or
// "nearby". Blocked people never see each other.
//
// In the browser, "nearby" comes from location; the native apps will use
// Bluetooth for the same screens and the same API.

const (
	radarHereM   = 40 // closer than this reads as "here" (geohash-8 cells are about 38 m wide)
	metresPerDeg = 111_320.0
)

type radarPerson struct {
	UserID      string `json:"user_id"`
	DisplayName string `json:"display_name"`
	PhotoURL    string `json:"photo_url,omitempty"`
	Near        string `json:"near"`            // here | nearby
	State       string `json:"state,omitempty"` // sent | received
	TapCount    int    `json:"tap_count"`       // taps you two already have; 0 for strangers
	Game        string `json:"game,omitempty"`  // their Outbreak side, for people you're connected to
	dist        float64
}

type radarMatch struct {
	TapID    string            `json:"tap_id"`
	TapCount int               `json:"tap_count"`
	Peer     map[string]string `json:"peer"`
}

// handleRadar refreshes the caller's presence and lists who is nearby.
func (s *Server) handleRadar(w http.ResponseWriter, r *http.Request, userID string) {
	var req struct {
		DeviceID string `json:"device_id"`
		Geohash  string `json:"geohash"`
	}
	if err := decode(r, &req); err != nil {
		writeErr(w, err)
		return
	}
	if len(req.Geohash) != 8 || !protocol.IsGeohash(req.Geohash) {
		writeErr(w, fail(400, "bad_geohash", "geohash must be 8 geohash characters"))
		return
	}
	var (
		people  []radarPerson
		matches []radarMatch
	)
	err := s.st.Tx(func(tx store.Tx) error {
		if err := s.checkDevice(tx, userID, req.DeviceID); err != nil {
			return err
		}
		now := s.cfg.Now()
		lat, lon := protocol.GeohashCenter(req.Geohash)
		me := store.Presence{UserID: userID, DeviceID: req.DeviceID, Geohash: req.Geohash, Lat: lat, Lon: lon, UpdatedAt: now}
		tx.PutPresence(me)
		people, matches = s.radarView(tx, me, now)
		return nil
	})
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"people": people, "matches": matches})
}

func (s *Server) radarView(tx store.Tx, me store.Presence, now time.Time) ([]radarPerson, []radarMatch) {
	pingSince := now.Add(-s.cfg.PingTTL)
	sent, received := map[string]bool{}, map[string]bool{}
	matches := []radarMatch{}
	for _, p := range tx.PingsFrom(me.UserID, pingSince) {
		if p.ChatID == "" {
			sent[p.To] = true
			continue
		}
		if u, ok := tx.User(p.To); ok {
			e, _ := tx.Edge(store.Pair(me.UserID, p.To))
			matches = append(matches, radarMatch{TapID: p.ChatID, TapCount: e.TapCount,
				Peer: map[string]string{"user_id": u.ID, "display_name": u.DisplayName, "photo_url": u.PhotoURL}})
		}
	}
	for _, p := range tx.PingsTo(me.UserID, pingSince) {
		if p.ChatID == "" {
			received[p.From] = true
		}
	}
	var states map[string]store.GameState
	if u, _ := tx.User(me.UserID); !u.GameOptOut {
		states = peopleStates(tx, me.UserID, isoWeek(now))
	}
	people := []radarPerson{}
	for _, p := range s.nearby(tx, me, now) {
		u, ok := tx.User(p.UserID)
		if !ok || u.Frozen || tx.Blocked(me.UserID, p.UserID) {
			continue
		}
		e, _ := tx.Edge(store.Pair(me.UserID, p.UserID))
		count := 0
		if e.Status == store.EdgeActive {
			count = e.TapCount
		}
		rp := radarPerson{UserID: u.ID, DisplayName: u.DisplayName, PhotoURL: u.PhotoURL, Near: "nearby", TapCount: count,
			Game: string(states[u.ID]), dist: protocol.GeohashDistanceM(me.Geohash, p.Geohash)}
		if rp.dist <= radarHereM {
			rp.Near = "here"
		}
		switch {
		case received[u.ID]:
			rp.State = "received"
		case sent[u.ID]:
			rp.State = "sent"
		}
		people = append(people, rp)
	}
	// People waiting on you first, then the closest.
	slices.SortStableFunc(people, func(a, b radarPerson) int {
		if (a.State == "received") != (b.State == "received") {
			if a.State == "received" {
				return -1
			}
			return 1
		}
		switch {
		case a.dist < b.dist:
			return -1
		case a.dist > b.dist:
			return 1
		}
		return 0
	})
	return people, matches
}

// nearby lists other people whose radar is open within RadarM of me.
func (s *Server) nearby(tx store.Tx, me store.Presence, now time.Time) []store.Presence {
	dLat := s.cfg.RadarM / metresPerDeg
	dLon := s.cfg.RadarM / (metresPerDeg * math.Max(math.Cos(me.Lat*math.Pi/180), 0.01))
	var out []store.Presence
	for _, p := range tx.PresenceNear(me.Lat-dLat, me.Lat+dLat, me.Lon-dLon, me.Lon+dLon, now.Add(-s.cfg.RadarFresh)) {
		if p.UserID != me.UserID && protocol.GeohashDistanceM(me.Geohash, p.Geohash) <= s.cfg.RadarM {
			out = append(out, p)
		}
	}
	return out
}

// handleRadarOff takes the caller off the radar and withdraws their
// unanswered taps.
func (s *Server) handleRadarOff(w http.ResponseWriter, _ *http.Request, userID string) {
	err := s.st.Tx(func(tx store.Tx) error {
		tx.DeletePresence(userID)
		for _, p := range tx.PingsFrom(userID, time.Time{}) {
			if p.ChatID == "" {
				tx.DeletePing(p.From, p.To)
			}
		}
		return nil
	})
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]bool{"visible": false})
}

// handleRadarTap taps someone on the radar. If they already tapped you, it
// connects you and answers like a matched claim; otherwise it waits for
// them to tap back.
func (s *Server) handleRadarTap(w http.ResponseWriter, r *http.Request, userID string) {
	var req struct {
		UserID   string `json:"user_id"`
		DeviceID string `json:"device_id"`
	}
	if err := decode(r, &req); err != nil {
		writeErr(w, err)
		return
	}
	rec := s.recorder(protocol.Claim{DeviceID: req.DeviceID, Transport: "radar"}, userID)
	var matched *store.Tap
	err := s.st.Tx(func(tx store.Tx) error {
		matched = nil
		now := s.cfg.Now()
		if err := s.checkDevice(tx, userID, req.DeviceID); err != nil {
			return err
		}
		if req.UserID == userID {
			return fail(400, "self_tap", "that's you")
		}
		me, ok := tx.Presence(userID)
		if !ok || now.Sub(me.UpdatedAt) > s.cfg.RadarFresh {
			return fail(409, "radar_off", "open the radar first")
		}
		them, ok := tx.Presence(req.UserID)
		u, uok := tx.User(req.UserID)
		// Blocked, frozen and gone all look the same as walked away.
		if !ok || !uok || u.Frozen || tx.Blocked(userID, req.UserID) ||
			now.Sub(them.UpdatedAt) > s.cfg.RadarFresh || protocol.GeohashDistanceM(me.Geohash, them.Geohash) > s.cfg.RadarM {
			return fail(409, "not_nearby", "they're not nearby anymore")
		}
		if len(tx.PingsFrom(userID, now.Add(-time.Hour))) >= s.cfg.PingsPerHour ||
			tx.TapsByDeviceSince(req.DeviceID, now.Add(-time.Hour)) >= s.cfg.TapsPerDevicePerHour {
			return fail(429, "rate_limited", "that's a lot of taps for one hour")
		}
		theirs, ok := tx.Ping(req.UserID, userID)
		if !ok || theirs.ChatID != "" || now.Sub(theirs.CreatedAt) > s.cfg.PingTTL {
			tx.PutPing(store.Ping{From: userID, To: req.UserID, DeviceID: req.DeviceID, CreatedAt: now})
			return nil
		}
		tp, err := s.commitTap(tx, userID, req.DeviceID, req.UserID, theirs.DeviceID, me.Geohash[:7], "", now)
		if err != nil {
			return err
		}
		theirs.ChatID = tp.ID
		tx.PutPing(theirs)
		tx.PutPing(store.Ping{From: userID, To: req.UserID, DeviceID: req.DeviceID, CreatedAt: now, ChatID: tp.ID})
		matched = &tp
		return nil
	})
	switch {
	case err != nil:
		rec("rejected", errCode(err))
		writeErr(w, err)
	case matched == nil:
		writeJSON(w, 200, map[string]string{"status": "waiting"})
	default:
		select { // play the tap (Outbreak, events) before answering
		case <-s.enqueueTap(matched.ID):
		case <-time.After(3 * time.Second):
		}
		rec("matched", "")
		s.writeMatch(w, userID, *matched)
	}
}

// handleRadarUntap withdraws your tap on someone, or turns down theirs.
func (s *Server) handleRadarUntap(w http.ResponseWriter, r *http.Request, userID string) {
	other := r.PathValue("id")
	err := s.st.Tx(func(tx store.Tx) error {
		for _, k := range [][2]string{{userID, other}, {other, userID}} {
			if p, ok := tx.Ping(k[0], k[1]); ok && p.ChatID == "" {
				tx.DeletePing(k[0], k[1])
			}
		}
		return nil
	})
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}
