package server_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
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
		Geohash string `json:"geohash"`
	}
	var wg sync.WaitGroup
	wg.Add(1)
	var pollErr error
	go func() { // a waits for a scan, as the app does
		defer wg.Done()
		pollErr = a.Do("GET", "/v1/tap/relay?nonce="+url.QueryEscape(sa.Nonce), nil, &got)
	}()
	time.Sleep(50 * time.Millisecond)
	if err := b.Do("POST", "/v1/tap/relay", map[string]string{"to_nonce": sa.Nonce, "nonce": sb.Nonce, "eph_pub": sb.EphPub(), "geohash": ghB}, nil); err != nil {
		t.Fatalf("relay: %v", err)
	}
	wg.Wait()
	if pollErr != nil || !got.Scanned || got.Nonce != sb.Nonce || got.Geohash != ghB {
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
	wantCode(t, b.Do("POST", "/v1/tap/relay", map[string]string{"to_nonce": sa.Nonce, "nonce": sb.Nonce, "eph_pub": sb.EphPub(), "geohash": "not<gh>"}, nil), "bad_relay")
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

// Two instances sharing one store, as on serverless hosting: an account and
// a QR relay made on one are seen on the other.
func TestAccountAndRelayAcrossInstances(t *testing.T) {
	st := storetest.New(t)
	cfg, err := server.DefaultConfig()
	if err != nil {
		t.Fatal(err)
	}
	cfg.Logf = nil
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
	// An account made on one instance works on the other.
	p := onboard(t, one, "Ada")
	p.Base = two.URL
	var me struct {
		User struct {
			DisplayName string `json:"display_name"`
		} `json:"user"`
	}
	if err := p.Do("GET", "/v1/me", nil, &me); err != nil || me.User.DisplayName != "Ada" {
		t.Fatalf("account from instance 1 on instance 2: %+v %v", me, err)
	}

	a, b := onboard(t, one, "A"), onboard(t, one, "B")
	b.Base = two.URL
	gh := protocol.Geohash(38.6247, -90.1848, 7)
	ra, rb, ea, eb := qrTap(t, a, b, gh, gh)
	if ea != nil || eb != nil || ra.Status != "matched" || rb.Status != "matched" {
		t.Fatalf("QR tap across instances: %v %v", ea, eb)
	}
}
