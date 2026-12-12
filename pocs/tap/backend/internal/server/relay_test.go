package server_test

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/rohithIlluri/POC-S/pocs/tap/backend/internal/server"
	"github.com/rohithIlluri/POC-S/pocs/tap/backend/internal/store/storetest"
	"github.com/rohithIlluri/POC-S/pocs/tap/protocol"
	"github.com/rohithIlluri/POC-S/pocs/tap/sim"
)

// qrTap runs the browser app's QR flow: a shows a code, b scans it and
// relays its half, a picks the half up, and both submit claims.
func qrTap(t *testing.T, a, b *sim.Phone, ghA, ghB string) (sim.Match, sim.Match, error, error) {
	t.Helper()
	sa, err := a.StartTap()
	if err != nil {
		t.Fatal(err)
	}
	sb, err := b.StartTap()
	if err != nil {
		t.Fatal(err)
	}
	var got struct {
		Scanned bool   `json:"scanned"`
		Nonce   string `json:"nonce"`
		EphPub  string `json:"eph_pub"`
	}
	var wg sync.WaitGroup
	wg.Add(1)
	var pollErr error
	go func() { // a waits for a scan, as the app does
		defer wg.Done()
		pollErr = a.Do("GET", "/v1/tap/relay?nonce="+url.QueryEscape(sa.Nonce), nil, &got)
	}()
	time.Sleep(50 * time.Millisecond)
	if err := b.Do("POST", "/v1/tap/relay", map[string]string{"to_nonce": sa.Nonce, "nonce": sb.Nonce, "eph_pub": sb.EphPub()}, nil); err != nil {
		t.Fatalf("relay: %v", err)
	}
	wg.Wait()
	if pollErr != nil || !got.Scanned || got.Nonce != sb.Nonce {
		t.Fatalf("a's poll: %+v %v", got, pollErr)
	}
	m := sim.Measurement{DistanceCM: 20, Transport: protocol.TransportQRBLE}
	ma, mb := m, m
	ma.Geohash, mb.Geohash = ghA, ghB
	var (
		ra, rb sim.Match
		ea, eb error
		wg2    sync.WaitGroup
	)
	wg2.Add(2)
	go func() {
		defer wg2.Done()
		c, sig, err := sb.Claim(sa.Nonce, sa.EphPub(), mb)
		if err != nil {
			eb = err
			return
		}
		rb, eb = b.Submit(c, sig)
	}()
	go func() {
		defer wg2.Done()
		c, sig, err := sa.Claim(got.Nonce, got.EphPub, ma)
		if err != nil {
			ea = err
			return
		}
		ra, ea = a.Submit(c, sig)
	}()
	wg2.Wait()
	return ra, rb, ea, eb
}

func TestQRRelayTap(t *testing.T) {
	ts := newServer(t, nil)
	a, b := onboard(t, ts, "Ada"), onboard(t, ts, "Ben")
	here := protocol.Geohash(38.6247, -90.1848, 7)
	block := protocol.Geohash(38.6290, -90.1900, 7) // ~650 m away: GPS indoors
	ra, rb, ea, eb := qrTap(t, a, b, here, block)
	if ea != nil || eb != nil || ra.Status != "matched" || rb.Status != "matched" {
		t.Fatalf("QR tap: %+v %v / %+v %v", ra, ea, rb, eb)
	}
	if ra.Receipt.TapID != rb.Receipt.TapID {
		t.Fatal("both sides should get the same tap")
	}
	// The game was played before the claim answered.
	var g struct {
		Last *struct {
			TapID string `json:"tap_id"`
		} `json:"last"`
	}
	if err := a.Do("GET", "/v1/game", nil, &g); err != nil || g.Last == nil || g.Last.TapID != ra.Receipt.TapID {
		t.Fatalf("game not played before the response: %+v %v", g.Last, err)
	}
}

func TestQRRelayRejects(t *testing.T) {
	c := &clock{}
	ts := newServer(t, func(cfg *server.Config) { cfg.Now = c.Now })
	a, b, x := onboard(t, ts, "Ada"), onboard(t, ts, "Ben"), onboard(t, ts, "Xan")
	sa, _ := a.StartTap()
	sb, _ := b.StartTap()
	sx, _ := x.StartTap()
	relay := func(p *sim.Phone, to string, s *sim.TapSession) error {
		return p.Do("POST", "/v1/tap/relay", map[string]string{"to_nonce": to, "nonce": s.Nonce, "eph_pub": s.EphPub()}, nil)
	}
	sa2, _ := a.StartTap()
	wantCode(t, relay(a, sa.Nonce, sa2), "self_tap")
	if err := relay(b, sa.Nonce, sb); err != nil {
		t.Fatal(err)
	}
	if err := relay(b, sa.Nonce, sb); err != nil {
		t.Fatalf("a repeat scan by the same phone is fine: %v", err)
	}
	wantCode(t, relay(x, sa.Nonce, sx), "code_used")
	// b can't read a's relay.
	wantCode(t, b.Do("GET", "/v1/tap/relay?nonce="+url.QueryEscape(sa.Nonce), nil, nil), "device_unknown")
	// Codes expire with their nonce.
	sa3, _ := a.StartTap()
	c.Advance(25 * time.Second)
	sx2, _ := x.StartTap()
	wantCode(t, relay(x, sa3.Nonce, sx2), "code_expired")
	// Far apart is still refused, however the halves travelled.
	a2, b2 := onboard(t, ts, "A2"), onboard(t, ts, "B2")
	_, _, ea, _ := qrTap(t, a2, b2, protocol.Geohash(38.6247, -90.1848, 7), protocol.Geohash(38.70, -90.30, 7))
	wantCode(t, ea, "location_mismatch")
}

func TestRelayPollTimesOut(t *testing.T) {
	ts := newServer(t, nil)
	a := onboard(t, ts, "Ada")
	sa, _ := a.StartTap()
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", ts.URL+"/v1/tap/relay?nonce="+url.QueryEscape(sa.Nonce), nil)
	req.Header.Set("Authorization", "Bearer "+a.Token)
	if _, err := http.DefaultClient.Do(req); err == nil {
		t.Fatal("expected the poll to still be waiting")
	}
}

func TestTwilioSender(t *testing.T) {
	var got url.Values
	var auth string
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		got, _ = url.ParseQuery(string(body))
		u, p, _ := r.BasicAuth()
		auth = u + ":" + p
		if !strings.HasSuffix(r.URL.Path, "/Accounts/AC123/Messages.json") {
			w.WriteHeader(404)
			return
		}
		w.WriteHeader(201)
	}))
	defer fake.Close()
	ts := newServer(t, func(cfg *server.Config) {
		cfg.DevOTP = false
		cfg.SMS = server.Twilio{AccountSID: "AC123", AuthToken: "tok", From: "+15550001111", BaseURL: fake.URL}
	})
	var resp map[string]any
	p := sim.NewPhone(ts.URL, "Ada")
	if err := p.Do("POST", "/v1/auth/otp/start", map[string]string{"phone": "+13145559999"}, &resp); err != nil {
		t.Fatal(err)
	}
	if _, leaked := resp["dev_code"]; leaked {
		t.Fatal("the code must not be in the response when SMS is on")
	}
	if got.Get("To") != "+13145559999" || got.Get("From") != "+15550001111" || !strings.Contains(got.Get("Body"), "Tap code") || auth != "AC123:tok" {
		t.Fatalf("twilio got %v auth %q", got, auth)
	}
	var status map[string]bool
	if err := p.Do("GET", "/v1/status", nil, &status); err != nil || status["preview_signin"] || !status["sms"] {
		t.Fatalf("status %v %v", status, err)
	}
}

func TestTwilioFromEnv(t *testing.T) {
	env := map[string]string{}
	get := func(k string) string { return env[k] }
	if s, err := server.TwilioFromEnv(get); s != nil || err != nil {
		t.Fatal("no settings should mean no sender")
	}
	env["TWILIO_ACCOUNT_SID"] = "AC1"
	if _, err := server.TwilioFromEnv(get); err == nil {
		t.Fatal("partial settings should be an error")
	}
	env["TWILIO_AUTH_TOKEN"], env["TWILIO_FROM"] = "t", "MG1"
	if s, err := server.TwilioFromEnv(get); s == nil || err != nil {
		t.Fatal(err)
	}
}

// Two instances sharing one store, as on serverless hosting: a code issued
// by one verifies on the other, and a QR relay posted on one is picked up on
// the other.
func TestSignInAndRelayAcrossInstances(t *testing.T) {
	st := storetest.New(t)
	cfg, err := server.DefaultConfig()
	if err != nil {
		t.Fatal(err)
	}
	cfg.DevOTP, cfg.Logf = true, nil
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
	var start struct {
		Code string `json:"dev_code"`
	}
	p := sim.NewPhone(one.URL, "Ada")
	if err := p.Do("POST", "/v1/auth/otp/start", map[string]string{"phone": "+13145550777"}, &start); err != nil {
		t.Fatal(err)
	}
	p.Base = two.URL
	var verify struct {
		Token string `json:"token"`
	}
	if err := p.Do("POST", "/v1/auth/otp/verify", map[string]string{"phone": "+13145550777", "code": start.Code, "display_name": "Ada"}, &verify); err != nil || verify.Token == "" {
		t.Fatalf("code from instance 1 should verify on instance 2: %v", err)
	}
	// The spent code can't be reused on either instance.
	p.Base = one.URL
	wantCode(t, p.Do("POST", "/v1/auth/otp/verify", map[string]string{"phone": "+13145550777", "code": start.Code}, nil), "otp_expired")

	a, b := onboard(t, one, "A"), onboard(t, one, "B")
	b.Base = two.URL
	gh := protocol.Geohash(38.6247, -90.1848, 7)
	ra, rb, ea, eb := qrTap(t, a, b, gh, gh)
	if ea != nil || eb != nil || ra.Status != "matched" || rb.Status != "matched" {
		t.Fatalf("QR tap across instances: %v %v", ea, eb)
	}
}
