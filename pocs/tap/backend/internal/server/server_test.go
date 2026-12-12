package server_test

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/rohithIlluri/POC-S/pocs/tap/backend/internal/server"
	"github.com/rohithIlluri/POC-S/pocs/tap/backend/internal/store/storetest"
	"github.com/rohithIlluri/POC-S/pocs/tap/protocol"
	"github.com/rohithIlluri/POC-S/pocs/tap/sim"
)

type clock struct {
	mu     sync.Mutex
	offset time.Duration
}

func (c *clock) Now() time.Time          { c.mu.Lock(); defer c.mu.Unlock(); return time.Now().Add(c.offset) }
func (c *clock) Advance(d time.Duration) { c.mu.Lock(); c.offset += d; c.mu.Unlock() }

var phoneSeq atomic.Int64

func newServer(t *testing.T, mutate func(*server.Config)) *httptest.Server {
	t.Helper()
	cfg, err := server.DefaultConfig()
	if err != nil {
		t.Fatal(err)
	}
	cfg.DevOTP = true
	cfg.ClaimWait = 1500 * time.Millisecond
	cfg.Logf = nil
	if mutate != nil {
		mutate(&cfg)
	}
	srv, err := server.New(cfg, storetest.New(t))
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(srv)
	servers.Store(ts.URL, srv)
	t.Cleanup(func() { ts.Close(); srv.Close() })
	return ts
}

var servers sync.Map // test server URL → *server.Server, for Flush

func onboard(t *testing.T, ts *httptest.Server, name string) *sim.Phone {
	t.Helper()
	p := sim.NewPhone(ts.URL, name)
	if err := p.Onboard(fmt.Sprintf("+1314555%04d", phoneSeq.Add(1))); err != nil {
		t.Fatalf("onboard %s: %v", name, err)
	}
	return p
}

func tap(t *testing.T, a, b *sim.Phone) (sim.Result, sim.Result) {
	t.Helper()
	return tapWith(t, a, b, sim.DefaultMeasurement(), sim.DefaultMeasurement())
}

func tapWith(t *testing.T, a, b *sim.Phone, ma, mb sim.Measurement) (sim.Result, sim.Result) {
	t.Helper()
	ra, rb, err := sim.Handshake(a, b, ma, mb)
	if err != nil {
		t.Fatalf("handshake: %v", err)
	}
	return ra, rb
}

func mustMatch(t *testing.T, r sim.Result) sim.Match {
	t.Helper()
	if r.Err != nil {
		t.Fatalf("want match, got %v", r.Err)
	}
	if r.Match.Status != "matched" {
		t.Fatalf("want matched, got %q", r.Match.Status)
	}
	return r.Match
}

func wantCode(t *testing.T, err error, code string) {
	t.Helper()
	if got := sim.Code(err); got != code {
		t.Fatalf("want error %q, got %v", code, err)
	}
}

type peopleResp struct {
	Groups []struct {
		Title   string `json:"title"`
		EventID string `json:"event_id"`
		People  []struct {
			UserID   string `json:"user_id"`
			Name     string `json:"display_name"`
			TapCount int    `json:"tap_count"`
			Note     string `json:"note"`
			Place    string `json:"place"`
		} `json:"people"`
	} `json:"groups"`
	Total int `json:"total"`
}

func people(t *testing.T, p *sim.Phone) peopleResp {
	t.Helper()
	var out peopleResp
	if err := p.Do("GET", "/v1/people", nil, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestTapCreatesEdgeWithVerifiableReceipt(t *testing.T) {
	ts := newServer(t, nil)
	alice, bob := onboard(t, ts, "Alice"), onboard(t, ts, "Bob")
	ra, rb := tap(t, alice, bob)
	ma, mb := mustMatch(t, ra), mustMatch(t, rb)

	if ma.Receipt.TapID != mb.Receipt.TapID {
		t.Fatalf("sides got different taps: %s vs %s", ma.Receipt.TapID, mb.Receipt.TapID)
	}
	if ma.Peer.DisplayName != "Bob" || mb.Peer.DisplayName != "Alice" {
		t.Errorf("peers: alice saw %q, bob saw %q", ma.Peer.DisplayName, mb.Peer.DisplayName)
	}
	var key struct {
		PublicKey string `json:"public_key"`
	}
	if err := alice.Do("GET", "/v1/receipt-key", nil, &key); err != nil {
		t.Fatal(err)
	}
	pub, err := protocol.ParsePublicKey(key.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	if err := protocol.Verify(pub, ma.Receipt.Canonical(), ma.Signature); err != nil {
		t.Errorf("receipt does not verify: %v", err)
	}

	pa := people(t, alice)
	if pa.Total != 1 || pa.Groups[0].People[0].Name != "Bob" {
		t.Fatalf("alice's people: %+v", pa)
	}
	if pa.Groups[0].People[0].Place == "" {
		t.Error("place should be visible by default")
	}

	// A repeat tap counts as a tap but not as a new edge.
	ra, _ = tap(t, alice, bob)
	if got := mustMatch(t, ra).TapCount; got != 2 {
		t.Errorf("tap_count after repeat = %d, want 2", got)
	}
	if got := people(t, alice).Total; got != 1 {
		t.Errorf("repeat tap created a second connection: %d", got)
	}
}

func TestReplayAndRetry(t *testing.T) {
	ts := newServer(t, nil)
	alice, bob := onboard(t, ts, "Alice"), onboard(t, ts, "Bob")
	sa, _ := alice.StartTap()
	sb, _ := bob.StartTap()
	ca, siga, _ := sa.Claim(sb.Nonce, sb.EphPub(), sim.DefaultMeasurement())
	cb, sigb, _ := sb.Claim(sa.Nonce, sa.EphPub(), sim.DefaultMeasurement())
	done := make(chan sim.Result)
	go func() { m, err := alice.Submit(ca, siga); done <- sim.Result{Match: m, Err: err} }()
	mb, err := bob.Submit(cb, sigb)
	if err != nil {
		t.Fatal(err)
	}
	ma := mustMatch(t, <-done)

	// A retried request returns the same receipt instead of a second tap.
	again, err := alice.Submit(ca, siga)
	if err != nil || again.Receipt.TapID != ma.Receipt.TapID || mb.Receipt.TapID != ma.Receipt.TapID {
		t.Fatalf("retry: %+v %v", again, err)
	}

	// Reusing a spent nonce in a new handshake is a replay.
	sc, _ := bob.StartTap()
	replay, sig, _ := sa.Claim(sc.Nonce, sc.EphPub(), sim.DefaultMeasurement())
	_, err = alice.Submit(replay, sig)
	wantCode(t, err, "nonce_used")
}

func TestRejectsBadClaims(t *testing.T) {
	far := sim.DefaultMeasurement()
	far.DistanceCM = 400 // a relay: the phones are in different rooms
	skewed := sim.DefaultMeasurement()
	skewed.ElapsedOffset = 5 * time.Second
	elsewhere := sim.DefaultMeasurement()
	elsewhere.Geohash = protocol.Geohash(40.7128, -74.0060, 7) // New York

	cases := []struct {
		name         string
		ma, mb       sim.Measurement
		codeA, codeB string // "" means the side times out (status expired)
	}{
		{"relay distance", far, sim.DefaultMeasurement(), "too_far", ""},
		{"skewed clock", skewed, sim.DefaultMeasurement(), "clock_mismatch", ""},
		{"different places", elsewhere, sim.DefaultMeasurement(), "location_mismatch", "location_mismatch"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ts := newServer(t, func(c *server.Config) { c.ClaimWait = 500 * time.Millisecond })
			a, b := onboard(t, ts, "A"), onboard(t, ts, "B")
			ra, rb := tapWith(t, a, b, tc.ma, tc.mb)
			check := func(side string, r sim.Result, code string) {
				if code == "" {
					if r.Err != nil || r.Match.Status != "expired" {
						t.Errorf("%s: want expired, got %+v %v", side, r.Match, r.Err)
					}
					return
				}
				if sim.Code(r.Err) != code {
					t.Errorf("%s: want %s, got %v", side, code, r.Err)
				}
			}
			check("A", ra, tc.codeA)
			check("B", rb, tc.codeB)
			if people(t, a).Total != 0 {
				t.Error("a rejected tap created an edge")
			}
		})
	}
}

// Each claim alone is within the 2 s skew of the server's clock, but the two
// measurements are 2.5 s apart: not one simultaneous tap.
func TestTimingMismatch(t *testing.T) {
	ts := newServer(t, nil)
	a, b := onboard(t, ts, "A"), onboard(t, ts, "B")
	sa, _ := a.StartTap()
	sb, _ := b.StartTap()
	time.Sleep(1400 * time.Millisecond)
	early, late := sim.DefaultMeasurement(), sim.DefaultMeasurement()
	early.ElapsedOffset, late.ElapsedOffset = -1250*time.Millisecond, 1250*time.Millisecond
	ca, siga, _ := sa.Claim(sb.Nonce, sb.EphPub(), early)
	cb, sigb, _ := sb.Claim(sa.Nonce, sa.EphPub(), late)
	errs := make(chan error, 2)
	go func() { _, err := a.Submit(ca, siga); errs <- err }()
	go func() { _, err := b.Submit(cb, sigb); errs <- err }()
	for range 2 {
		wantCode(t, <-errs, "timing_mismatch")
	}
}

func TestTamperedSignature(t *testing.T) {
	ts := newServer(t, nil)
	a, b := onboard(t, ts, "A"), onboard(t, ts, "B")
	sa, _ := a.StartTap()
	sb, _ := b.StartTap()
	c, sig, _ := sa.Claim(sb.Nonce, sb.EphPub(), sim.DefaultMeasurement())
	c.DistanceCM = 1
	_, err := a.Submit(c, sig)
	wantCode(t, err, "bad_signature")
}

func TestSelfTap(t *testing.T) {
	ts := newServer(t, nil)
	a := onboard(t, ts, "A")
	second := sim.NewPhone(ts.URL, "A's tablet")
	second.Token, second.UserID = a.Token, a.UserID
	if err := second.RegisterDevice(); err != nil {
		t.Fatal(err)
	}
	ra, rb := tap(t, a, second)
	if sim.Code(ra.Err) != "self_tap" && sim.Code(rb.Err) != "self_tap" {
		t.Fatalf("want self_tap, got %v / %v", ra.Err, rb.Err)
	}
}

func TestRemoveBlockAndReport(t *testing.T) {
	ts := newServer(t, nil)
	alice, bob := onboard(t, ts, "Alice"), onboard(t, ts, "Bob")
	mustMatch(t, func() sim.Result { r, _ := tap(t, alice, bob); return r }())

	if err := alice.Do("PUT", "/v1/people/"+bob.UserID+"/note", map[string]string{"text": "met at DevFest"}, nil); err != nil {
		t.Fatal(err)
	}
	if got := people(t, alice).Groups[0].People[0].Note; got != "met at DevFest" {
		t.Errorf("note = %q", got)
	}
	if got := people(t, bob).Groups[0].People[0].Note; got != "" {
		t.Errorf("bob can see alice's private note: %q", got)
	}
	if err := bob.Do("PUT", "/v1/people/"+alice.UserID+"/place", map[string]bool{"hidden": true}, nil); err != nil {
		t.Fatal(err)
	}
	if got := people(t, alice).Groups[0].People[0].Place; got != "" {
		t.Errorf("place hidden by bob still shown to alice: %q", got)
	}

	// Silent removal: gone for both sides.
	if err := alice.Do("DELETE", "/v1/people/"+bob.UserID, nil, nil); err != nil {
		t.Fatal(err)
	}
	if people(t, alice).Total != 0 || people(t, bob).Total != 0 {
		t.Fatal("removed edge still listed")
	}
	// A fresh tap is fresh consent and restores the connection.
	mustMatch(t, func() sim.Result { r, _ := tap(t, alice, bob); return r }())
	if people(t, bob).Total != 1 {
		t.Fatal("re-tap did not restore the connection")
	}
	// Blocking removes the edge and refuses future taps.
	if err := alice.Do("POST", "/v1/blocks", map[string]string{"user_id": bob.UserID}, nil); err != nil {
		t.Fatal(err)
	}
	ra, rb := tap(t, alice, bob)
	if sim.Code(ra.Err) != "blocked" || sim.Code(rb.Err) != "blocked" {
		t.Fatalf("want blocked, got %v / %v", ra.Err, rb.Err)
	}
	err := bob.Do("PUT", "/v1/people/"+alice.UserID+"/note", map[string]string{"text": "x"}, nil)
	wantCode(t, err, "not_connected")
	// Strangers can't be reported (or probed).
	carol := onboard(t, ts, "Carol")
	err = carol.Do("POST", "/v1/reports", map[string]string{"user_id": alice.UserID, "reason": "spam"}, nil)
	wantCode(t, err, "not_connected")
}

func TestRepeatReportsFreezeTapping(t *testing.T) {
	ts := newServer(t, nil)
	mallory := onboard(t, ts, "Mallory")
	for i := range 3 {
		p := onboard(t, ts, fmt.Sprintf("P%d", i))
		mustMatch(t, func() sim.Result { r, _ := tap(t, p, mallory); return r }())
		if err := p.Do("POST", "/v1/reports", map[string]string{"user_id": mallory.UserID, "reason": "harassment"}, nil); err != nil {
			t.Fatal(err)
		}
	}
	_, err := mallory.StartTap()
	wantCode(t, err, "frozen")
}

type eventsResp struct {
	Events []struct {
		ID        string `json:"id"`
		Name      string `json:"name"`
		TapCount  int    `json:"tap_count"`
		PeopleMet int    `json:"people_met"`
	} `json:"events"`
}

// eventsOf lets the event worker catch up, then lists p's events.
func eventsOf(t *testing.T, ts *httptest.Server, p *sim.Phone) eventsResp {
	t.Helper()
	v, _ := servers.Load(ts.URL)
	v.(*server.Server).Flush()
	var out eventsResp
	if err := p.Do("GET", "/v1/events", nil, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestEventModeAndRecap(t *testing.T) {
	ts := newServer(t, nil)
	var ps []*sim.Phone
	for i := range 6 {
		ps = append(ps, onboard(t, ts, fmt.Sprintf("Guest%d", i)))
	}
	host := ps[0]
	// Five taps in one place within the hour form an event.
	for i := 1; i <= 4; i++ {
		r, _ := tap(t, host, ps[i])
		mustMatch(t, r)
		if n := len(eventsOf(t, ts, host).Events); n != 0 {
			t.Fatalf("event formed after only %d taps", i)
		}
	}
	r, _ := tap(t, ps[4], ps[5])
	mustMatch(t, r)
	evs := eventsOf(t, ts, ps[5])
	if len(evs.Events) != 1 {
		t.Fatalf("fifth tap did not form an event: %+v", evs)
	}
	evID := evs.Events[0].ID
	// Later taps there join it.
	r, _ = tap(t, host, ps[5])
	mustMatch(t, r)
	evs = eventsOf(t, ts, host)
	if len(evs.Events) != 1 || evs.Events[0].ID != evID || evs.Events[0].TapCount != 6 || evs.Events[0].PeopleMet != 5 {
		t.Fatalf("host events after sixth tap: %+v", evs)
	}
	if err := host.Do("PUT", "/v1/events/"+evID, map[string]string{"name": "DevFest"}, nil); err != nil {
		t.Fatal(err)
	}
	err := ps[1].Do("PUT", "/v1/events/"+evID, map[string]string{"name": "Other"}, nil)
	wantCode(t, err, "already_named")

	var recap struct {
		Headline string `json:"headline"`
	}
	if err := host.Do("GET", "/v1/events/"+evID+"/recap", nil, &recap); err != nil {
		t.Fatal(err)
	}
	if recap.Headline != "Met 5 humans at DevFest. Zero bots." {
		t.Errorf("headline = %q", recap.Headline)
	}
	resp, err := http.Get(ts.URL + "/v1/events/" + evID + "/recap.svg?token=" + host.Token)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || !strings.Contains(string(body), "DevFest") {
		t.Errorf("recap.svg: %d %.80s", resp.StatusCode, body)
	}
	if g := people(t, host).Groups; len(g) == 0 || g[0].Title != "DevFest" {
		t.Errorf("people not grouped by event: %+v", g)
	}
}

func TestRateLimit(t *testing.T) {
	ts := newServer(t, func(c *server.Config) { c.TapsPerDevicePerHour = 2 })
	a, b := onboard(t, ts, "A"), onboard(t, ts, "B")
	for range 2 {
		mustMatch(t, func() sim.Result { r, _ := tap(t, a, b); return r }())
	}
	ra, _ := tap(t, a, b)
	wantCode(t, ra.Err, "rate_limited")
}

func TestNonceExpires(t *testing.T) {
	clk := &clock{}
	ts := newServer(t, func(c *server.Config) { c.Now = clk.Now })
	a, b := onboard(t, ts, "A"), onboard(t, ts, "B")
	sa, _ := a.StartTap()
	sb, _ := b.StartTap()
	clk.Advance(30 * time.Second)
	m := sim.DefaultMeasurement()
	m.ElapsedOffset = 30 * time.Second // the phone's clock agrees; the nonce is simply old
	c, sig, _ := sa.Claim(sb.Nonce, sb.EphPub(), m)
	_, err := a.Submit(c, sig)
	wantCode(t, err, "nonce_expired")
}

func TestDeleteAccountRemovesEverything(t *testing.T) {
	ts := newServer(t, nil)
	alice, bob := onboard(t, ts, "Alice"), onboard(t, ts, "Bob")
	mustMatch(t, func() sim.Result { r, _ := tap(t, alice, bob); return r }())
	var export struct {
		Connections []struct {
			Name string `json:"display_name"`
		} `json:"connections"`
	}
	if err := alice.Do("GET", "/v1/me/export", nil, &export); err != nil || len(export.Connections) != 1 {
		t.Fatalf("export: %+v %v", export, err)
	}
	if err := alice.Do("DELETE", "/v1/me", nil, nil); err != nil {
		t.Fatal(err)
	}
	if people(t, bob).Total != 0 {
		t.Error("deleted user still in bob's people")
	}
	err := alice.Do("GET", "/v1/me", nil, nil)
	wantCode(t, err, "unauthenticated")
}

func TestOTPLocksAfterWrongCodes(t *testing.T) {
	ts := newServer(t, nil)
	p := sim.NewPhone(ts.URL, "X")
	if err := p.Do("POST", "/v1/auth/otp/start", map[string]string{"phone": "+13145559999"}, nil); err != nil {
		t.Fatal(err)
	}
	var err error
	for range 6 {
		err = p.Do("POST", "/v1/auth/otp/verify", map[string]string{"phone": "+13145559999", "code": "nope", "display_name": "X"}, nil)
	}
	wantCode(t, err, "otp_locked")
	err = p.Do("POST", "/v1/auth/otp/start", map[string]string{"phone": "555"}, nil)
	wantCode(t, err, "bad_phone")
}

// TestSurvivesRestart stands up a second server over the same store with
// the same secrets — what a redeploy does — and checks a returning user
// finds their account, their connections and a verifiable receipt.
func TestSurvivesRestart(t *testing.T) {
	st := storetest.New(t)
	cfg, err := server.DefaultConfig()
	if err != nil {
		t.Fatal(err)
	}
	c := &clock{}
	cfg.DevOTP, cfg.Logf, cfg.Now = true, nil, c.Now
	boot := func() *httptest.Server {
		srv, err := server.New(cfg, st)
		if err != nil {
			t.Fatal(err)
		}
		ts := httptest.NewServer(srv)
		t.Cleanup(ts.Close)
		return ts
	}
	first := boot()
	alice, bob := sim.NewPhone(first.URL, "Alice"), sim.NewPhone(first.URL, "Bob")
	if err := alice.Onboard("+13145550001"); err != nil {
		t.Fatal(err)
	}
	if err := bob.Onboard("+13145550002"); err != nil {
		t.Fatal(err)
	}
	ra, _ := tap(t, alice, bob)
	m := mustMatch(t, ra)
	first.Close()
	c.Advance(31 * time.Second) // sign-in limits live in the store and survive the restart

	second := boot()
	again := sim.NewPhone(second.URL, "ignored for returning users")
	if err := again.Onboard("+13145550001"); err != nil {
		t.Fatal(err)
	}
	if again.UserID != alice.UserID {
		t.Fatalf("returning user got a new account: %s vs %s", again.UserID, alice.UserID)
	}
	if p := people(t, again); p.Total != 1 || p.Groups[0].People[0].Name != "Bob" {
		t.Fatalf("connections lost across restart: %+v", p)
	}
	var key struct {
		PublicKey string `json:"public_key"`
	}
	if err := again.Do("GET", "/v1/receipt-key", nil, &key); err != nil {
		t.Fatal(err)
	}
	pub, err := protocol.ParsePublicKey(key.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	if err := protocol.Verify(pub, m.Receipt.Canonical(), m.Signature); err != nil {
		t.Errorf("receipt from before the restart no longer verifies: %v", err)
	}
}

// mesh onboards phones and taps every pair, so each has len-1 connections.
func mesh(t *testing.T, ts *httptest.Server, names ...string) []*sim.Phone {
	t.Helper()
	var ps []*sim.Phone
	for _, n := range names {
		ps = append(ps, onboard(t, ts, n))
	}
	for i := range ps {
		for j := i + 1; j < len(ps); j++ {
			r, _ := tap(t, ps[i], ps[j])
			mustMatch(t, r)
		}
	}
	eventsOf(t, ts, ps[0]) // let the event worker assign first taps
	return ps
}

type roundResp struct {
	Unlocked    bool `json:"unlocked"`
	Connections int  `json:"connections"`
	Polls       []struct {
		Index    int    `json:"index"`
		Prompt   string `json:"prompt"`
		Answered bool   `json:"answered"`
		Options  []struct {
			UserID string `json:"user_id"`
		} `json:"options"`
	} `json:"polls"`
}

func round(t *testing.T, p *sim.Phone) roundResp {
	t.Helper()
	var r roundResp
	if err := p.Do("GET", "/v1/props/round", nil, &r); err != nil {
		t.Fatal(err)
	}
	return r
}

// pollWith returns the index of an unanswered poll offering target.
func pollWith(t *testing.T, p *sim.Phone, target string) int {
	t.Helper()
	for _, poll := range round(t, p).Polls {
		for _, o := range poll.Options {
			if o.UserID == target && !poll.Answered {
				return poll.Index
			}
		}
	}
	t.Fatalf("no open poll offers %s", target)
	return -1
}

func vote(p *sim.Phone, index int, pick string) error {
	return p.Do("POST", "/v1/props/vote", map[string]any{"index": index, "pick": pick}, nil)
}

type inboxResp struct {
	Picks []struct {
		Prompt   string `json:"prompt"`
		PickedOn string `json:"picked_on"`
		Hint     string `json:"hint"`
	} `json:"picks"`
}

func rawGet(t *testing.T, p *sim.Phone, path string) string {
	t.Helper()
	req, _ := http.NewRequest("GET", p.Base+path, nil)
	req.Header.Set("Authorization", "Bearer "+p.Token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return string(b)
}

func TestPropsUnlocksAtFiveConnections(t *testing.T) {
	ts := newServer(t, nil)
	host := onboard(t, ts, "Host")
	var guests []*sim.Phone
	for i := range 5 {
		g := onboard(t, ts, fmt.Sprintf("Guest%d", i))
		guests = append(guests, g)
		r, _ := tap(t, host, g)
		mustMatch(t, r)
		if i == 3 {
			if rr := round(t, host); rr.Unlocked || len(rr.Polls) != 0 || rr.Connections != 4 {
				t.Fatalf("unlocked at 4 connections: %+v", rr)
			}
			wantCode(t, vote(host, 0, ""), "no_round")
		}
	}
	rr := round(t, host)
	if !rr.Unlocked || len(rr.Polls) != 12 {
		t.Fatalf("round at 5 connections: unlocked=%v polls=%d", rr.Unlocked, len(rr.Polls))
	}
	conn := map[string]bool{}
	for _, g := range guests {
		conn[g.UserID] = true
	}
	prompts := map[string]bool{}
	for _, p := range rr.Polls {
		if len(p.Options) != 4 || prompts[p.Prompt] || p.Prompt == "" {
			t.Fatalf("bad poll %+v", p)
		}
		prompts[p.Prompt] = true
		seen := map[string]bool{}
		for _, o := range p.Options {
			if !conn[o.UserID] || seen[o.UserID] {
				t.Fatalf("option %s is not a distinct connection", o.UserID)
			}
			seen[o.UserID] = true
		}
	}
	if again := round(t, host); again.Polls[0].Prompt != rr.Polls[0].Prompt {
		t.Error("round changed within the week")
	}
}

func TestPropsVotesAreRealAndAnonymous(t *testing.T) {
	ts := newServer(t, nil)
	ps := mesh(t, ts, "Alice", "Bob", "Cara", "Dev", "Eli", "Fay")
	alice, bob := ps[0], ps[1]

	i := pollWith(t, alice, bob.UserID)
	if err := vote(alice, i, bob.UserID); err != nil {
		t.Fatal(err)
	}
	wantCode(t, vote(alice, i, bob.UserID), "already_answered")
	j := pollWith(t, alice, ps[2].UserID)
	wantCode(t, vote(alice, j, alice.UserID), "bad_pick")
	if err := vote(alice, j, ""); err != nil { // skipping is always allowed
		t.Fatal(err)
	}

	var inbox inboxResp
	if err := bob.Do("GET", "/v1/props/inbox", nil, &inbox); err != nil {
		t.Fatal(err)
	}
	if len(inbox.Picks) != 1 || inbox.Picks[0].Prompt == "" || len(inbox.Picks[0].PickedOn) != 10 {
		t.Fatalf("inbox = %+v", inbox)
	}
	if !strings.HasPrefix(inbox.Picks[0].Hint, "someone from ") {
		t.Errorf("hint missing though all 5 of Bob's connections met at one event: %+v", inbox.Picks[0])
	}
	for _, path := range []string{"/v1/props/inbox", "/v1/props/card", "/v1/props/card.svg"} {
		body := rawGet(t, bob, path)
		if strings.Contains(body, alice.UserID) || strings.Contains(body, "Alice") {
			t.Errorf("%s reveals the voter: %.200s", path, body)
		}
	}
	var card struct {
		People   int    `json:"people"`
		Picks    int    `json:"picks"`
		Headline string `json:"headline"`
	}
	if err := bob.Do("GET", "/v1/props/card", nil, &card); err != nil {
		t.Fatal(err)
	}
	if card.People != 1 || card.Picks != 1 || card.Headline != "1 person I've actually met picked me this week" {
		t.Errorf("card = %+v", card)
	}
	if svg := rawGet(t, bob, "/v1/props/card.svg"); !strings.Contains(svg, "Meet them.") {
		t.Errorf("card.svg: %.120s", svg)
	}
	// Nobody else received anything: no generated picks.
	for _, p := range ps[2:] {
		var in inboxResp
		_ = p.Do("GET", "/v1/props/inbox", nil, &in)
		if len(in.Picks) != 0 {
			t.Errorf("%s has picks nobody made: %+v", p.Name, in)
		}
	}
}

func TestPropsHintNeedsEnoughConnections(t *testing.T) {
	ts := newServer(t, func(c *server.Config) { c.PropsHintMin = 6 })
	ps := mesh(t, ts, "Alice", "Bob", "Cara", "Dev", "Eli", "Fay")
	if err := vote(ps[0], pollWith(t, ps[0], ps[1].UserID), ps[1].UserID); err != nil {
		t.Fatal(err)
	}
	var inbox inboxResp
	_ = ps[1].Do("GET", "/v1/props/inbox", nil, &inbox)
	if len(inbox.Picks) != 1 || inbox.Picks[0].Hint != "" {
		t.Errorf("hint shown with only 5 connections at the event: %+v", inbox)
	}
}

func TestPropsRemovalAndDeletionDropBothWays(t *testing.T) {
	ts := newServer(t, nil)
	ps := mesh(t, ts, "Alice", "Bob", "Cara", "Dev", "Eli", "Fay", "Gus")
	alice, bob, cara := ps[0], ps[1], ps[2]
	if err := vote(alice, pollWith(t, alice, bob.UserID), bob.UserID); err != nil {
		t.Fatal(err)
	}
	open := pollWith(t, alice, bob.UserID) // a second poll still offering Bob

	// Bob removes Alice: her pick disappears for him, and he disappears for her.
	if err := bob.Do("DELETE", "/v1/people/"+alice.UserID, nil, nil); err != nil {
		t.Fatal(err)
	}
	var inbox inboxResp
	_ = bob.Do("GET", "/v1/props/inbox", nil, &inbox)
	if len(inbox.Picks) != 0 {
		t.Errorf("removed connection's pick still shown: %+v", inbox)
	}
	for _, p := range round(t, alice).Polls {
		for _, o := range p.Options {
			if o.UserID == bob.UserID {
				t.Fatalf("removed connection still offered in poll %d", p.Index)
			}
		}
	}
	wantCode(t, vote(alice, open, bob.UserID), "not_connected")

	// Cara picks Bob, then deletes her account: the pick goes with her.
	if err := vote(cara, pollWith(t, cara, bob.UserID), bob.UserID); err != nil {
		t.Fatal(err)
	}
	_ = bob.Do("GET", "/v1/props/inbox", nil, &inbox)
	if len(inbox.Picks) != 1 {
		t.Fatalf("Cara's pick missing: %+v", inbox)
	}
	if err := cara.Do("DELETE", "/v1/me", nil, nil); err != nil {
		t.Fatal(err)
	}
	_ = bob.Do("GET", "/v1/props/inbox", nil, &inbox)
	if len(inbox.Picks) != 0 {
		t.Errorf("deleted account's pick still shown: %+v", inbox)
	}
}

func TestPropsInvitePage(t *testing.T) {
	ts := newServer(t, nil)
	resp, err := http.Get(ts.URL + "/props")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || !strings.Contains(string(b), "You can't send Props online.") {
		t.Errorf("invite page: %d %.100s", resp.StatusCode, b)
	}
}

// A device with claims pending under two pair keys must not turn one
// nonce into two taps.
func TestOneNonceOneTap(t *testing.T) {
	ts := newServer(t, nil)
	a, b, c := onboard(t, ts, "A"), onboard(t, ts, "B"), onboard(t, ts, "C")
	sa, _ := a.StartTap()
	sb, _ := b.StartTap()
	sc, _ := c.StartTap()
	m := sim.DefaultMeasurement()
	ab, sigAB, _ := sa.Claim(sb.Nonce, sb.EphPub(), m)
	ac, sigAC, _ := sa.Claim(sc.Nonce, sc.EphPub(), m)
	ba, sigBA, _ := sb.Claim(sa.Nonce, sa.EphPub(), m)
	ca, sigCA, _ := sc.Claim(sa.Nonce, sa.EphPub(), m)

	results := make(chan error, 2)
	go func() { _, err := a.Submit(ab, sigAB); results <- err }()
	go func() { _, err := a.Submit(ac, sigAC); results <- err }()
	time.Sleep(200 * time.Millisecond) // both of A's claims are pending
	if _, err := b.Submit(ba, sigBA); err != nil {
		t.Fatalf("first handshake: %v", err)
	}
	_, err := c.Submit(ca, sigCA)
	wantCode(t, err, "nonce_used")
	<-results
	<-results
	if n := people(t, a).Total; n != 1 {
		t.Fatalf("one nonce produced %d connections", n)
	}
}

// A pending claim from an account deleted while it waited must not commit.
func TestPartnerDeletedWhileWaiting(t *testing.T) {
	ts := newServer(t, nil)
	a, b := onboard(t, ts, "A"), onboard(t, ts, "B")
	sa, _ := a.StartTap()
	sb, _ := b.StartTap()
	ca, sigA, _ := sa.Claim(sb.Nonce, sb.EphPub(), sim.DefaultMeasurement())
	cb, sigB, _ := sb.Claim(sa.Nonce, sa.EphPub(), sim.DefaultMeasurement())
	done := make(chan struct{})
	go func() { _, _ = a.Submit(ca, sigA); close(done) }()
	time.Sleep(200 * time.Millisecond)
	if err := a.Do("DELETE", "/v1/me", nil, nil); err != nil {
		t.Fatal(err)
	}
	_, err := b.Submit(cb, sigB)
	wantCode(t, err, "partner_expired")
	<-done
	if people(t, b).Total != 0 {
		t.Error("edge created with a deleted account")
	}
}

// A claim that outlives shutdown's grace period still commits and is
// assigned an event inline, instead of panicking on the closed queue.
func TestMatchAfterClose(t *testing.T) {
	ts := newServer(t, nil)
	a, b := onboard(t, ts, "A"), onboard(t, ts, "B")
	v, _ := servers.Load(ts.URL)
	v.(*server.Server).Close()
	r, _ := tap(t, a, b)
	mustMatch(t, r)
}

func TestPropsHiddenFromRecipientsBelowThreshold(t *testing.T) {
	ts := newServer(t, nil)
	ps := mesh(t, ts, "Vic", "P1", "P2", "P3", "P4")
	vic := ps[0]
	newbie := onboard(t, ts, "Newbie") // will know only Vic
	r, _ := tap(t, vic, newbie)
	mustMatch(t, r)
	if err := vote(vic, pollWith(t, vic, newbie.UserID), newbie.UserID); err != nil {
		t.Fatal(err)
	}
	var inbox inboxResp
	_ = newbie.Do("GET", "/v1/props/inbox", nil, &inbox)
	var card struct {
		People int `json:"people"`
	}
	_ = newbie.Do("GET", "/v1/props/card", nil, &card)
	if len(inbox.Picks) != 0 || card.People != 0 {
		t.Fatalf("a user with 1 connection sees picks (which name the voter): %+v %+v", inbox, card)
	}
	for _, p := range ps[1:] { // four more connections: now picks can't be traced
		r, _ := tap(t, p, newbie)
		mustMatch(t, r)
	}
	_ = newbie.Do("GET", "/v1/props/inbox", nil, &inbox)
	if len(inbox.Picks) != 1 {
		t.Fatalf("pick not shown after unlocking: %+v", inbox)
	}
}

func TestOTPCannotBeFarmed(t *testing.T) {
	clk := &clock{}
	ts := newServer(t, func(c *server.Config) { c.Now = clk.Now })
	p := sim.NewPhone(ts.URL, "X")
	const phone = "+13145558888"
	start := func() error { return p.Do("POST", "/v1/auth/otp/start", map[string]string{"phone": phone}, nil) }
	verify := func(code, name string) error {
		return p.Do("POST", "/v1/auth/otp/verify", map[string]string{"phone": phone, "code": code, "display_name": name}, nil)
	}
	if err := start(); err != nil {
		t.Fatal(err)
	}
	wantCode(t, start(), "otp_cooldown")
	for range 3 {
		wantCode(t, verify("000000x", "X"), "otp_wrong")
	}
	clk.Advance(31 * time.Second)
	if err := start(); err != nil { // a new code...
		t.Fatal(err)
	}
	for range 2 { // ...but the wrong guesses carried over: 5 in total
		wantCode(t, verify("000000x", "X"), "otp_wrong")
	}
	wantCode(t, verify("000000x", "X"), "otp_locked")
	clk.Advance(31 * time.Second)
	wantCode(t, start(), "otp_locked")
	clk.Advance(time.Hour) // the window ends
	if err := start(); err != nil {
		t.Fatalf("after the window: %v", err)
	}
	for range 4 {
		clk.Advance(31 * time.Second)
		if err := start(); err != nil {
			t.Fatal(err)
		}
	}
	clk.Advance(31 * time.Second)
	wantCode(t, start(), "otp_limit")
}

func TestBadNameDoesNotConsumeCode(t *testing.T) {
	ts := newServer(t, nil)
	p := sim.NewPhone(ts.URL, "X")
	var start struct {
		DevCode string `json:"dev_code"`
	}
	if err := p.Do("POST", "/v1/auth/otp/start", map[string]string{"phone": "+13145557777"}, &start); err != nil {
		t.Fatal(err)
	}
	err := p.Do("POST", "/v1/auth/otp/verify", map[string]string{"phone": "+13145557777", "code": start.DevCode, "display_name": " "}, nil)
	wantCode(t, err, "bad_name")
	if err := p.Do("POST", "/v1/auth/otp/verify", map[string]string{"phone": "+13145557777", "code": start.DevCode, "display_name": "Xu"}, nil); err != nil {
		t.Fatalf("code was consumed by the rejected attempt: %v", err)
	}
}

type statsResp struct {
	Attempts    int     `json:"attempts"`
	Matched     int     `json:"matched"`
	SuccessRate float64 `json:"success_rate"`
	Failures    []struct {
		Code  string `json:"code"`
		Count int    `json:"count"`
	} `json:"failures"`
	ByTransport []struct {
		Transport string `json:"transport"`
		Attempts  int    `json:"attempts"`
		Matched   int    `json:"matched"`
	} `json:"by_transport"`
	Taps               int     `json:"taps"`
	ActiveUsers        int     `json:"active_users"`
	TapsPerActiveUser  float64 `json:"taps_per_active_user"`
	CrossPlatformShare float64 `json:"cross_platform_share"`
	CrossPlatformBase  int     `json:"cross_platform_base"`
	RetapCohort        int     `json:"retap_cohort"`
	Retapped           int     `json:"retapped"`
	RetapRate          float64 `json:"retap_rate"`
	GateMet            bool    `json:"gate_met"`
}

func TestPilotStats(t *testing.T) {
	clk := &clock{}
	ts := newServer(t, func(c *server.Config) {
		c.Now = clk.Now
		c.AdminToken = "admin-secret"
		c.ClaimWait = 300 * time.Millisecond
	})
	phone := func(name, platform string) *sim.Phone {
		p := sim.NewPhone(ts.URL, name)
		p.Platform = platform
		if err := p.Onboard(fmt.Sprintf("+1314556%04d", phoneSeq.Add(1))); err != nil {
			t.Fatal(err)
		}
		return p
	}
	a, b, c, d := phone("A", "ios"), phone("B", "android"), phone("C", "ios"), phone("D", "web")
	match := func(x, y *sim.Phone) {
		t.Helper()
		r, _ := tap(t, x, y)
		mustMatch(t, r)
	}
	match(a, b) // day 0: everyone's first taps
	match(a, c)
	clk.Advance(3 * 24 * time.Hour)
	match(a, b) // day 3: A and B tap again within 14 days; C never does
	clk.Advance(15 * 24 * time.Hour)
	match(a, b) // day 18: the only tap in the 7-day window, iPhone ↔ Android
	far := sim.DefaultMeasurement()
	far.DistanceCM = 400
	tapWith(t, a, d, far, sim.DefaultMeasurement()) // A rejected too_far, D expires

	admin := sim.NewPhone(ts.URL, "admin")
	err := admin.Do("GET", "/v1/admin/stats", nil, nil)
	wantCode(t, err, "not_found")
	admin.Token = "admin-secret"
	var st statsResp
	if err := admin.Do("GET", "/v1/admin/stats", nil, &st); err != nil {
		t.Fatal(err)
	}
	if st.Attempts != 4 || st.Matched != 2 || st.SuccessRate != 0.5 {
		t.Errorf("attempts: %+v", st)
	}
	if len(st.Failures) != 2 || st.Failures[0].Code != "expired" || st.Failures[1].Code != "too_far" {
		t.Errorf("failures: %+v", st.Failures)
	}
	if len(st.ByTransport) != 1 || st.ByTransport[0].Attempts != 4 || st.ByTransport[0].Matched != 2 {
		t.Errorf("by transport: %+v", st.ByTransport)
	}
	if st.Taps != 1 || st.ActiveUsers != 2 || st.TapsPerActiveUser != 1 {
		t.Errorf("north star: taps=%d active=%d per-user=%v", st.Taps, st.ActiveUsers, st.TapsPerActiveUser)
	}
	if st.CrossPlatformBase != 1 || st.CrossPlatformShare != 1 {
		t.Errorf("cross-platform: base=%d share=%v", st.CrossPlatformBase, st.CrossPlatformShare)
	}
	if st.RetapCohort != 3 || st.Retapped != 2 || !st.GateMet {
		t.Errorf("retap: cohort=%d retapped=%d rate=%v met=%v", st.RetapCohort, st.Retapped, st.RetapRate, st.GateMet)
	}
}

// Two server instances over one store, as on Cloud Run during a rollout:
// the first phone's claim lands on instance 1, its partner's on instance 2.
// Instance 2 can't wake instance 1's waiter, so the waiter must find the
// result in the store rather than sit out the whole ClaimWait.
func TestMatchAcrossInstances(t *testing.T) {
	st := storetest.New(t)
	cfg, err := server.DefaultConfig()
	if err != nil {
		t.Fatal(err)
	}
	cfg.DevOTP, cfg.Logf = true, nil
	cfg.ClaimWait = 8 * time.Second
	cfg.ClaimPoll = 50 * time.Millisecond
	boot := func() *httptest.Server {
		srv, err := server.New(cfg, st)
		if err != nil {
			t.Fatal(err)
		}
		ts := httptest.NewServer(srv)
		t.Cleanup(func() { ts.Close(); srv.Close() })
		return ts
	}
	one, two := boot(), boot()
	// Sign both phones in on instance 1 and point Bob at instance 2.
	alice, bob := onboard(t, one, "Alice"), onboard(t, one, "Bob")
	bob.Base = two.URL

	start := time.Now()
	ra, rb := tap(t, alice, bob)
	mustMatch(t, ra)
	mustMatch(t, rb)
	if took := time.Since(start); took > 3*time.Second {
		t.Fatalf("cross-instance match took %s; the waiter slept through ClaimWait", took)
	}
	if ra.Match.Receipt.TapID != rb.Match.Receipt.TapID {
		t.Error("the two instances produced different taps")
	}

	// A refused partner claim is also seen by the waiter on the other instance.
	sa, _ := alice.StartTap()
	sb, _ := bob.StartTap()
	m := sim.DefaultMeasurement()
	ca, siga, _ := sa.Claim(sb.Nonce, sb.EphPub(), m)
	cb, _, _ := sb.Claim(sa.Nonce, sa.EphPub(), m)
	cb.Geohash = protocol.Geohash(40.7128, -74.0060, 7) // Bob reports New York
	sigb, err := bob.SignClaim(cb)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { _, err := alice.Submit(ca, siga); done <- err }()
	time.Sleep(150 * time.Millisecond)
	_, err = bob.Submit(cb, sigb)
	wantCode(t, err, "location_mismatch")
	start = time.Now()
	wantCode(t, <-done, "partner_rejected")
	if took := time.Since(start); took > 3*time.Second {
		t.Fatalf("waiter learned of the refusal after %s", took)
	}
}
