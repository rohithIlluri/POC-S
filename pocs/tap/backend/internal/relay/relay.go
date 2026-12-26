// Package relay is Tap's server: a switchboard that knows nobody.
//
// A phone is a key pair it made itself. Every request is signed with that
// key, so the server can tell requests from the same phone apart without
// accounts, passwords or any record of who anyone is. It does three things:
//
//   - Radar: a phone with its radar open says roughly where it is (a
//     geohash-8 cell) and gets back the other phones near it. Presence is
//     forgotten 30 seconds after the phone stops saying so.
//   - Mail: phones send each other end-to-end encrypted envelopes. The
//     server can't read them, empties each one the moment it's delivered,
//     and deletes undelivered ones after ten minutes.
//   - Reports: a phone several others report drops off the radar and can't
//     send for 24 hours. Reports name only key fingerprints and are deleted
//     after 24 hours.
//
// Everything else (names, people, chats, the Outbreak game) lives on the
// phones.
package relay

import (
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log"
	"math"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/rohithIlluri/POC-S/pocs/tap/backend/internal/store"
	"github.com/rohithIlluri/POC-S/pocs/tap/geo"
)

type Config struct {
	Now    func() time.Time
	Static fs.FS  // the web app; nil serves only the API
	Store  string // which store, for /healthz: "memory" or "postgres"
	Logf   func(format string, args ...any)

	RadarM        float64       // how far the radar reaches
	RadarMax      int           // how many people one radar lists, nearest first
	AroundM       float64       // how far the "people around" count reaches: a sign of life when nobody is near
	Fresh         time.Duration // presence older than this is off the radar
	MailTTL       time.Duration // undelivered mail is deleted after this
	MailPerMinute int           // envelopes one phone may send a minute
	ReportWindow  time.Duration // reports count, and are kept, this long
	ReportsToHide int           // distinct reporters that take a phone off the radar
	Limits        Limits
	TrustProxy    bool            // read the caller's address from the proxy's header (Vercel)
	Secret        []byte          // keys the fingerprints of addresses; shared by instances, never stored
	Blocked       map[string]bool // device ids the operator has removed from Tap
	MaxSkew       time.Duration   // allowed clock difference on signed requests
}

func DefaultConfig() Config {
	return Config{
		Now: time.Now, Logf: log.Printf,
		RadarM: 100, RadarMax: 30, AroundM: 2000, Fresh: 30 * time.Second, MailTTL: 10 * time.Minute, MailPerMinute: 60,
		ReportWindow: 24 * time.Hour, ReportsToHide: 3, MaxSkew: time.Minute, Limits: DefaultLimits(),
	}
}

type Server struct {
	cfg Config
	st  store.Store
	mux *http.ServeMux

	forgetMu   sync.Mutex
	lastForget time.Time
}

func New(cfg Config, st store.Store) *Server {
	s := &Server{cfg: cfg, st: st, mux: http.NewServeMux()}
	s.mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, 200, map[string]string{"status": "ok", "store": s.cfg.Store})
	})
	s.mux.HandleFunc("POST /v1/radar", s.signed(s.handleRadar))
	s.mux.HandleFunc("DELETE /v1/radar", s.signed(s.handleRadarOff))
	s.mux.HandleFunc("POST /v1/send", s.signed(s.handleSend))
	s.mux.HandleFunc("POST /v1/inbox", s.signed(s.handleInbox))
	s.mux.HandleFunc("POST /v1/report", s.signed(s.handleReport))
	if cfg.Static != nil {
		s.mux.Handle("GET /", newStatic(cfg.Static))
	}
	return s
}

// forgetEvery is how often an instance sweeps expired rows while it is busy.
// Expired rows are already invisible to everyone; this is when they're erased.
const forgetEvery = 15 * time.Second

// The app loads nothing from anywhere else and talks only to this server, so
// the browser is told to refuse anything more. That also keeps a stray script
// from reaching the keys or the chats on the phone.
const contentSecurityPolicy = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
	"connect-src 'self'; media-src 'self' blob:; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("Content-Security-Policy", contentSecurityPolicy)
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("Permissions-Policy", "geolocation=(self), camera=(), microphone=(self), payment=(), usb=()")
	h.Set("Cross-Origin-Opener-Policy", "same-origin")
	h.Set("Cache-Control", "no-cache") // the app files are tiny; a fix should reach phones at once
	s.forgetOld()
	s.mux.ServeHTTP(w, r)
}

// forgetOld deletes expired rows at most every forgetEvery per instance. It runs
// on requests rather than a timer because serverless instances sleep
// between them.
func (s *Server) forgetOld() {
	now := s.cfg.Now()
	s.forgetMu.Lock()
	if now.Sub(s.lastForget) < forgetEvery {
		s.forgetMu.Unlock()
		return
	}
	s.lastForget = now
	s.forgetMu.Unlock()
	if err := s.st.Tx(func(tx store.Tx) error {
		tx.Forget(now.Add(-s.cfg.Fresh), now.Add(-s.cfg.MailTTL), now.Add(-s.cfg.ReportWindow), now)
		return nil
	}); err != nil {
		s.cfg.Logf("forget: %v", err)
	}
}

// ---- radar ----

type person struct {
	Device  string `json:"device"`
	Name    string `json:"name"`
	SignKey string `json:"sign_key"`
	BoxKey  string `json:"box_key"`
	Bind    string `json:"bind"`
	Near    string `json:"near"` // here | nearby
	dist    float64
	net     string
}

const (
	hereM        = 40 // closer than this reads as "here" (geohash-8 cells are about 38 m wide)
	metresPerDeg = 111_320.0
)

func (s *Server) handleRadar(w http.ResponseWriter, r *http.Request, c caller) {
	var req struct {
		Name    string `json:"name"`
		Geohash string `json:"geohash"`
		BoxKey  string `json:"box_key"`
		Bind    string `json:"bind"`
	}
	if err := json.Unmarshal(c.body, &req); err != nil {
		s.writeErr(w, fail(400, "bad_json", "request body must be JSON"))
		return
	}
	name := strings.TrimSpace(req.Name)
	switch {
	case name == "" || utf8.RuneCountInString(name) > 40:
		s.writeErr(w, fail(400, "bad_name", "your name needs 1–40 characters"))
		return
	case len(req.Geohash) != 8 || !geo.IsGeohash(req.Geohash):
		s.writeErr(w, fail(400, "bad_geohash", "geohash must be 8 geohash characters"))
		return
	case !validKey(req.BoxKey) || !verify(c.key, req.BoxKey, req.Bind):
		s.writeErr(w, fail(400, "bad_box_key", "box_key must be a P-256 key signed by your signing key"))
		return
	}
	var people []person
	more, around := 0, 0
	arrived := errors.New("arrived")
	admitted := false
	see := func(tx store.Tx) error {
		now := s.cfg.Now()
		more = 0 // a retried transaction starts over
		if s.hidden(tx, c.device, now) {
			return fail(403, "hidden", "several people reported this phone; it's off the radar for a day")
		}
		if !admitted {
			was, ok := tx.PresenceOf(c.device)
			if !ok || was.UpdatedAt.Before(now.Add(-s.cfg.Fresh)) || jumped(was, req.Geohash, now) {
				return arrived
			}
		}
		lat, lon := geo.GeohashCenter(req.Geohash)
		me := store.Presence{Device: c.device, SignKey: c.keyB64, BoxKey: req.BoxKey, Bind: req.Bind, Name: name,
			Geohash: req.Geohash, Lat: lat, Lon: lon, UpdatedAt: now, Net: c.net}
		tx.PutPresence(me)
		people = s.nearby(tx, me, now)
		if max := s.cfg.RadarMax; max > 0 && len(people) > max { // a crowd: the nearest are listed, the rest are only counted
			more = len(people) - max
			people = share(people, max, s.cfg.Limits.NetShare)
		}
		return nil
	}
	err := s.st.Tx(see)
	if err == arrived { // the limits are checked outside the transaction, so phones on one network don't conflict
		if err = s.arrive(c); err == nil {
			admitted = true
			err = s.st.Tx(see)
		}
	}
	if err != nil {
		s.writeErr(w, err)
		return
	}
	if len(people) == 0 { // only an empty radar shows it
		around = s.around(req.Geohash)
	}
	writeJSON(w, 200, map[string]any{"people": people, "more": more, "around": around})
}

func (s *Server) nearby(tx store.Tx, me store.Presence, now time.Time) []person {
	dLat := s.cfg.RadarM / metresPerDeg
	dLon := s.cfg.RadarM / (metresPerDeg * math.Max(math.Cos(me.Lat*math.Pi/180), 0.01))
	out := []person{}
	present := tx.PresenceNear(me.Lat-dLat, me.Lat+dLat, me.Lon-dLon, me.Lon+dLon, now.Add(-s.cfg.Fresh))
	devices := make([]string, len(present))
	for i, p := range present {
		devices[i] = p.Device
	}
	reports := s.reporters(tx, now, devices...) // one query for everyone, however big the crowd
	for _, p := range present {
		d := geo.GeohashDistanceM(me.Geohash, p.Geohash)
		if p.Device == me.Device || d > s.cfg.RadarM || s.cfg.Blocked[p.Device] || reports[p.Device] >= s.cfg.ReportsToHide {
			continue
		}
		near := "nearby"
		if d <= hereM {
			near = "here"
		}
		out = append(out, person{Device: p.Device, Name: p.Name, SignKey: p.SignKey, BoxKey: p.BoxKey, Bind: p.Bind, Near: near, dist: d, net: p.Net})
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].dist < out[j].dist }) // closest first
	return out
}

// around counts other phones with the radar open within AroundM: only a
// number, rounded down to tens past 10, so it says "Tap is alive here" without
// saying who or where. It is a nicety, so if the count fails the radar still works.
func (s *Server) around(geohash string) int {
	if s.cfg.AroundM <= 0 {
		return 0
	}
	lat, lon := geo.GeohashCenter(geohash)
	dLat := s.cfg.AroundM / metresPerDeg
	dLon := s.cfg.AroundM / (metresPerDeg * math.Max(math.Cos(lat*math.Pi/180), 0.01))
	n, err := s.st.CountNear(lat-dLat, lat+dLat, lon-dLon, lon+dLon, s.cfg.Now().Add(-s.cfg.Fresh))
	if err != nil {
		s.cfg.Logf("around: %v", err)
		return 0
	}
	n-- // not me
	if n > 10 {
		n = n / 10 * 10
	}
	return max(n, 0)
}

func (s *Server) hidden(tx store.Tx, device string, now time.Time) bool {
	return s.reporters(tx, now, device)[device] >= s.cfg.ReportsToHide
}

func (s *Server) reporters(tx store.Tx, now time.Time, devices ...string) map[string]int {
	return tx.Reporters(devices, now.Add(-s.cfg.ReportWindow), s.cfg.Limits.NetReports)
}

func (s *Server) handleRadarOff(w http.ResponseWriter, _ *http.Request, c caller) {
	if err := s.st.Tx(func(tx store.Tx) error { tx.DeletePresence(c.device); return nil }); err != nil {
		s.writeErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]bool{"visible": false})
}

// ---- mail ----

// Room for a 30-second voice message (about 40 KB of audio, which grows by a
// third each time it is base64-encoded: once by the phone, once when sealed).
const maxPayload = 96 << 10

// One poll delivers at most this much; the next, two seconds later, carries on.
// Vercel refuses responses over 4.5 MB, and by then the mail would be emptied.
const maxDelivery = 3 << 20

func (s *Server) handleSend(w http.ResponseWriter, r *http.Request, c caller) {
	var req struct {
		To      string `json:"to"`
		Payload string `json:"payload"`
	}
	if err := json.Unmarshal(c.body, &req); err != nil {
		s.writeErr(w, fail(400, "bad_json", "request body must be JSON"))
		return
	}
	if !validDevice(req.To) || req.To == c.device {
		s.writeErr(w, fail(400, "bad_recipient", "to must be another phone's device id"))
		return
	}
	if req.Payload == "" || len(req.Payload) > maxPayload {
		s.writeErr(w, fail(400, "bad_payload", "payload must be 1 to %d bytes", maxPayload))
		return
	}
	if !s.maySend(c, len(req.Payload)) {
		s.writeErr(w, tooFast)
		return
	}
	err := s.st.Tx(func(tx store.Tx) error {
		now := s.cfg.Now()
		if s.hidden(tx, c.device, now) {
			return fail(403, "hidden", "several people reported this phone; it can't send for a day")
		}
		if tx.SentSince(c.device, now.Add(-time.Minute)) >= s.cfg.MailPerMinute {
			return fail(429, "rate_limited", "slow down a little")
		}
		tx.PutMail(store.Mail{To: req.To, From: c.device, FromKey: c.keyB64, Payload: req.Payload, CreatedAt: now})
		return nil
	})
	if err != nil {
		s.writeErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]bool{"sent": true})
}

type delivered struct {
	From    string    `json:"from"`
	FromKey string    `json:"from_key"`
	Payload string    `json:"payload"`
	At      time.Time `json:"at"`
}

func (s *Server) handleInbox(w http.ResponseWriter, _ *http.Request, c caller) {
	out := []delivered{}
	err := s.st.Tx(func(tx store.Tx) error {
		out = out[:0] // a retried transaction starts over; keep nothing from the failed try
		for _, m := range tx.TakeMail(c.device, maxDelivery) {
			out = append(out, delivered{From: m.From, FromKey: m.FromKey, Payload: m.Payload, At: m.CreatedAt})
		}
		return nil
	})
	if err != nil {
		s.writeErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"mail": out})
}

// ---- reports ----

func (s *Server) handleReport(w http.ResponseWriter, _ *http.Request, c caller) {
	var req struct {
		About string `json:"about"`
	}
	if err := json.Unmarshal(c.body, &req); err != nil || !validDevice(req.About) || req.About == c.device {
		s.writeErr(w, fail(400, "bad_report", "about must be another phone's device id"))
		return
	}
	if !s.mayReport(c) {
		s.writeErr(w, tooFast)
		return
	}
	if err := s.st.Tx(func(tx store.Tx) error { tx.PutReport(c.device, req.About, c.net, s.cfg.Now()); return nil }); err != nil {
		s.writeErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]bool{"reported": true})
}

// ---- plumbing ----

type apiError struct {
	status int
	Code   string `json:"code"`
	Msg    string `json:"error"`
}

func (e *apiError) Error() string { return e.Code + ": " + e.Msg }

func fail(status int, code, format string, args ...any) *apiError {
	return &apiError{status: status, Code: code, Msg: sprintf(format, args...)}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func (s *Server) writeErr(w http.ResponseWriter, err error) {
	var ae *apiError
	if !errors.As(err, &ae) {
		// The database is busy or away. Say so, log why, and tell the phone to
		// try again shortly: it resends on its own, so nothing is lost.
		s.cfg.Logf("store: %v", err)
		w.Header().Set("Retry-After", "2")
		ae = &apiError{status: 503, Code: "busy", Msg: "busy for a moment, try again"}
	}
	writeJSON(w, ae.status, ae)
}

func readBody(r *http.Request) ([]byte, error) {
	b, err := io.ReadAll(http.MaxBytesReader(nil, r.Body, maxPayload+4<<10))
	if err != nil {
		return nil, fail(413, "too_large", "request body is too large")
	}
	return b, nil
}
