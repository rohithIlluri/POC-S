package relay_test

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	"github.com/rohithIlluri/POC-S/pocs/tap/backend/internal/relay"
	"github.com/rohithIlluri/POC-S/pocs/tap/backend/internal/store"
	"github.com/rohithIlluri/POC-S/pocs/tap/backend/internal/store/storetest"
	"github.com/rohithIlluri/POC-S/pocs/tap/geo"
)

var b64 = base64.RawURLEncoding

// Spots around the Gateway Arch: arch and steps are about 35 m apart (one
// geohash-8 cell over), the lawn about 75 m, and far away 3 km.
var (
	atArch  = geo.Geohash(38.62470, -90.18480, 8)
	atSteps = geo.Geohash(38.62490, -90.18470, 8)
	atLawn  = geo.Geohash(38.62540, -90.18480, 8)
	farAway = geo.Geohash(38.65000, -90.20000, 8)
)

type clock struct {
	mu  sync.Mutex
	off time.Duration
}

func (c *clock) Now() time.Time          { c.mu.Lock(); defer c.mu.Unlock(); return time.Now().Add(c.off) }
func (c *clock) Advance(d time.Duration) { c.mu.Lock(); c.off += d; c.mu.Unlock() }

func newServer(t *testing.T, c *clock, mutate func(*relay.Config)) *httptest.Server {
	t.Helper()
	cfg := relay.DefaultConfig()
	cfg.Logf = t.Logf
	cfg.TrustProxy = true
	if c != nil {
		cfg.Now = c.Now
	}
	if mutate != nil {
		mutate(&cfg)
	}
	ts := httptest.NewServer(relay.New(cfg, storetest.New(t)))
	t.Cleanup(ts.Close)
	return ts
}

// phone is a test client that signs its requests like the web app does.
type phone struct {
	t      *testing.T
	base   string
	name   string
	key    *ecdsa.PrivateKey
	keyB64 string
	box    string // a public key for the radar; tests never decrypt
	bind   string
	device string
	ip     string // each phone is on its own network unless a test says otherwise
	clock  func() time.Time
}

func pub(k *ecdsa.PrivateKey) string {
	raw := make([]byte, 65)
	raw[0] = 4
	k.X.FillBytes(raw[1:33])
	k.Y.FillBytes(raw[33:])
	return b64.EncodeToString(raw)
}

func (p *phone) sign(msg string) string {
	h := sha256.Sum256([]byte(msg))
	r, s, err := ecdsa.Sign(rand.Reader, p.key, h[:])
	if err != nil {
		p.t.Fatal(err)
	}
	sig := make([]byte, 64)
	r.FillBytes(sig[:32])
	s.FillBytes(sig[32:])
	return b64.EncodeToString(sig)
}

var phones atomic.Uint32

func newPhone(t *testing.T, ts *httptest.Server, name string) *phone {
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	boxKey, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	p := &phone{t: t, base: ts.URL, name: name, key: key, keyB64: pub(key), box: pub(boxKey), clock: time.Now}
	p.bind = p.sign(p.box)
	p.device = relay.DeviceID(p.keyB64)
	n := phones.Add(1)
	p.ip = fmt.Sprintf("10.%d.%d.%d", n>>16&255, n>>8&255, n&255)
	return p
}

type apiErr struct {
	Status int
	Code   string `json:"code"`
}

func (e *apiErr) Error() string { return fmt.Sprintf("%d %s", e.Status, e.Code) }

func (p *phone) do(method, path string, body, out any) error {
	var raw []byte
	if body != nil {
		raw, _ = json.Marshal(body)
	}
	req, _ := http.NewRequest(method, p.base+path, bytes.NewReader(raw))
	ms := strconv.FormatInt(p.clock().UnixMilli(), 10)
	sum := sha256.Sum256(raw)
	req.Header.Set("X-Tap-Key", p.keyB64)
	req.Header.Set("X-Forwarded-For", p.ip)
	req.Header.Set("X-Tap-Time", ms)
	req.Header.Set("X-Tap-Sig", p.sign(method+"\n"+path+"\n"+ms+"\n"+b64.EncodeToString(sum[:])))
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		e := &apiErr{Status: res.StatusCode}
		_ = json.NewDecoder(res.Body).Decode(e)
		return e
	}
	if out != nil {
		return json.NewDecoder(res.Body).Decode(out)
	}
	return nil
}

type person struct {
	Device, Name, Near string
	SignKey            string `json:"sign_key"`
	BoxKey             string `json:"box_key"`
	Bind               string
}

func (p *phone) radar(gh string) []person {
	p.t.Helper()
	var v struct{ People []person }
	if err := p.do("POST", "/v1/radar", map[string]string{"name": p.name, "geohash": gh, "box_key": p.box, "bind": p.bind}, &v); err != nil {
		p.t.Fatalf("%s radar: %v", p.name, err)
	}
	return v.People
}

func (p *phone) send(to *phone, payload string) error {
	return p.do("POST", "/v1/send", map[string]string{"to": to.device, "payload": payload}, nil)
}

type mail struct {
	From    string
	FromKey string `json:"from_key"`
	Payload string
}

func (p *phone) inbox() []mail {
	p.t.Helper()
	var v struct{ Mail []mail }
	if err := p.do("POST", "/v1/inbox", nil, &v); err != nil {
		p.t.Fatalf("%s inbox: %v", p.name, err)
	}
	return v.Mail
}

func wantCode(t *testing.T, err error, code string) {
	t.Helper()
	if e, ok := err.(*apiErr); !ok || e.Code != code {
		t.Fatalf("want %s, got %v", code, err)
	}
}

func find(people []person, p *phone) *person {
	for i := range people {
		if people[i].Device == p.device {
			return &people[i]
		}
	}
	return nil
}

func TestRadarShowsWhoIsNearby(t *testing.T) {
	c := &clock{}
	ts := newServer(t, c, nil)
	a, b, l, far := newPhone(t, ts, "Ada"), newPhone(t, ts, "Ben"), newPhone(t, ts, "Lee"), newPhone(t, ts, "Far")
	for _, p := range []*phone{a, b, l, far} {
		p.clock = c.Now
	}
	b.radar(atSteps)
	l.radar(atLawn)
	far.radar(farAway)
	got := a.radar(atArch)
	if len(got) != 2 || got[0].Device != b.device || got[0].Near != "here" || got[1].Device != l.device || got[1].Near != "nearby" {
		t.Fatalf("Ada's radar: %+v", got)
	}
	if got[0].Name != "Ben" || got[0].SignKey != b.keyB64 || got[0].BoxKey != b.box || got[0].Bind != b.bind {
		t.Fatalf("Ben's card should carry his keys: %+v", got[0])
	}
	// Closing the radar takes you off at once; going quiet takes 30 s.
	if err := b.do("DELETE", "/v1/radar", nil, nil); err != nil {
		t.Fatal(err)
	}
	c.Advance(31 * time.Second)
	if got := a.radar(atArch); len(got) != 0 {
		t.Fatalf("Ben closed and Lee went quiet: %+v", got)
	}
}

func TestRequestsMustBeSigned(t *testing.T) {
	ts := newServer(t, nil, nil)
	a := newPhone(t, ts, "Ada")
	res, _ := http.Post(ts.URL+"/v1/inbox", "application/json", nil)
	if res.StatusCode != 401 {
		t.Fatalf("unsigned: %d", res.StatusCode)
	}
	// A signature from another key.
	b := newPhone(t, ts, "Ben")
	b.keyB64 = a.keyB64
	if err := b.do("POST", "/v1/inbox", nil, nil); err == nil {
		t.Fatal("a forged signature was accepted")
	}
	// An old request.
	a.clock = func() time.Time { return time.Now().Add(-2 * time.Minute) }
	wantCode(t, a.do("POST", "/v1/inbox", nil, nil), "clock")
	a.clock = time.Now
	// A box key not signed by the caller.
	err := a.do("POST", "/v1/radar", map[string]string{"name": "Ada", "geohash": atArch, "box_key": a.box, "bind": newPhone(t, ts, "x").bind}, nil)
	wantCode(t, err, "bad_box_key")
	wantCode(t, a.do("POST", "/v1/radar", map[string]string{"name": "  ", "geohash": atArch, "box_key": a.box, "bind": a.bind}, nil), "bad_name")
	wantCode(t, a.do("POST", "/v1/radar", map[string]string{"name": "Ada", "geohash": "9yzg", "box_key": a.box, "bind": a.bind}, nil), "bad_geohash")
}

func TestMailIsDeliveredOnceAndNeverKept(t *testing.T) {
	c := &clock{}
	ts := newServer(t, c, nil)
	a, b := newPhone(t, ts, "Ada"), newPhone(t, ts, "Ben")
	a.clock, b.clock = c.Now, c.Now
	if err := a.send(b, "sealed-1"); err != nil {
		t.Fatal(err)
	}
	a.send(b, "sealed-2")
	got := b.inbox()
	if len(got) != 2 || got[0].Payload != "sealed-1" || got[1].Payload != "sealed-2" || got[0].From != a.device || got[0].FromKey != a.keyB64 {
		t.Fatalf("Ben's mail: %+v", got)
	}
	if again := b.inbox(); len(again) != 0 {
		t.Fatalf("mail delivered twice: %+v", again)
	}
	if got := a.inbox(); len(got) != 0 {
		t.Fatalf("Ada got mail: %+v", got)
	}
	// Undelivered mail is gone after ten minutes.
	a.send(b, "late")
	c.Advance(11 * time.Minute)
	a.radar(atArch) // any request lets the server forget
	if got := b.inbox(); len(got) != 0 {
		t.Fatalf("ten-minute-old mail delivered: %+v", got)
	}
	wantCode(t, a.do("POST", "/v1/send", map[string]string{"to": a.device, "payload": "x"}, nil), "bad_recipient")
	wantCode(t, a.do("POST", "/v1/send", map[string]string{"to": b.device, "payload": ""}, nil), "bad_payload")
}

func TestSendingIsRateLimited(t *testing.T) {
	ts := newServer(t, nil, func(cfg *relay.Config) { cfg.MailPerMinute = 3 })
	a, b := newPhone(t, ts, "Ada"), newPhone(t, ts, "Ben")
	for i := 0; i < 3; i++ {
		if err := a.send(b, "hi"); err != nil {
			t.Fatal(err)
		}
	}
	wantCode(t, a.send(b, "hi"), "rate_limited")
}

func TestReportedPhonesDropOffTheRadar(t *testing.T) {
	c := &clock{}
	ts := newServer(t, c, nil)
	z := newPhone(t, ts, "Zed")
	a := newPhone(t, ts, "Ada")
	reporters := []*phone{newPhone(t, ts, "R1"), newPhone(t, ts, "R2"), newPhone(t, ts, "R3")}
	for _, p := range append(reporters, z, a) {
		p.clock = c.Now
	}
	z.radar(atSteps)
	if find(a.radar(atArch), z) == nil {
		t.Fatal("Zed should be on Ada's radar")
	}
	for i, r := range reporters {
		if err := r.do("POST", "/v1/report", map[string]string{"about": z.device}, nil); err != nil {
			t.Fatal(err)
		}
		r.do("POST", "/v1/report", map[string]string{"about": z.device}, nil) // repeats count once
		if visible := find(a.radar(atArch), z) != nil; visible != (i < 2) {
			t.Fatalf("after %d reporters Zed visible = %v", i+1, visible)
		}
	}
	wantCode(t, z.do("POST", "/v1/radar", map[string]string{"name": "Zed", "geohash": atSteps, "box_key": z.box, "bind": z.bind}, nil), "hidden")
	wantCode(t, z.send(a, "hi"), "hidden")
	wantCode(t, a.do("POST", "/v1/report", map[string]string{"about": a.device}, nil), "bad_report")
	// A day later the reports are gone.
	c.Advance(25 * time.Hour)
	z.radar(atSteps)
	if find(a.radar(atArch), z) == nil {
		t.Fatal("Zed should be back after a day")
	}
}

func TestResponsesAreLockedDownAndNeverCached(t *testing.T) {
	ts := newServer(t, nil, nil)
	for _, path := range []string{"/healthz", "/nope"} {
		res, err := http.Get(ts.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		for _, h := range []string{"Content-Security-Policy", "X-Content-Type-Options", "Referrer-Policy", "Permissions-Policy"} {
			if res.Header.Get(h) == "" {
				t.Errorf("%s: no %s header", path, h)
			}
		}
		if len(res.Header.Values("Set-Cookie")) != 0 {
			t.Errorf("%s sets a cookie", path)
		}
	}
	res, _ := http.Get(ts.URL + "/healthz")
	res.Body.Close()
	if res.Header.Get("Cache-Control") != "no-store" {
		t.Errorf("API answers must never be cached, got %q", res.Header.Get("Cache-Control"))
	}
}

func TestAppFilesRevalidateWithETag(t *testing.T) {
	cfg := relay.DefaultConfig()
	cfg.Static = fstest.MapFS{"index.html": {Data: []byte("<h1>tap</h1>")}, "app.js": {Data: []byte("1")}}
	srv := httptest.NewServer(relay.New(cfg, storetest.New(t)))
	defer srv.Close()
	res, _ := http.Get(srv.URL + "/app.js")
	tag := res.Header.Get("ETag")
	res.Body.Close()
	if tag == "" || res.Header.Get("Cache-Control") != "no-cache" {
		t.Fatalf("want an ETag and no-cache, got %q %q", tag, res.Header.Get("Cache-Control"))
	}
	req, _ := http.NewRequest("GET", srv.URL+"/app.js", nil)
	req.Header.Set("If-None-Match", tag)
	res, _ = http.DefaultClient.Do(req)
	res.Body.Close()
	if res.StatusCode != 304 {
		t.Fatalf("unchanged file: want 304, got %d", res.StatusCode)
	}
}

// twice is a store whose transactions run, fail to commit and run again, the
// way Postgres retries on a serialization conflict. A letter is waiting each time.
type twice struct{}

type oneLetter struct{ store.Tx }

func (oneLetter) TakeMail(string, int) []store.Mail {
	return []store.Mail{{From: "a", FromKey: "k", Payload: "hello", CreatedAt: time.Unix(0, 0)}}
}

func (oneLetter) Forget(_, _, _, _ time.Time) {}

func (twice) CountNet(_, _ string, _ time.Time) (int, error) { return 0, nil }

func (twice) Take(string, int, time.Duration, time.Time) (int, error) { return 0, nil }

func (twice) CountNear(_, _, _, _ float64, _ time.Time) (int, error) { return 0, nil }

func (twice) Tx(fn func(store.Tx) error) error {
	_ = fn(oneLetter{}) // the first try; its result is thrown away
	return fn(oneLetter{})
}

func TestARetriedInboxDoesNotRepeatMail(t *testing.T) {
	cfg := relay.DefaultConfig()
	ts := httptest.NewServer(relay.New(cfg, twice{}))
	defer ts.Close()
	got := newPhone(t, ts, "Ben").inbox()
	if len(got) != 1 {
		t.Fatalf("one letter was waiting; the reply has %d", len(got))
	}
}

// A crowd in one place: each radar lists the nearest 30, counts the rest, and
// never lists the phone itself.
func TestRadarCapsAtTheNearest30(t *testing.T) {
	ts := newServer(t, &clock{}, nil)
	const crowd = 120
	crowded := make([]*phone, crowd)
	for i := range crowded {
		crowded[i] = newPhone(t, ts, fmt.Sprintf("P%d", i))
		crowded[i].radar("9yzgez3k")
	}
	for _, p := range crowded[:10] {
		var v struct {
			People []person
			More   int
		}
		if err := p.do("POST", "/v1/radar", map[string]string{"name": p.name, "geohash": "9yzgez3k", "box_key": p.box, "bind": p.bind}, &v); err != nil {
			t.Fatal(err)
		}
		if len(v.People) != 30 || v.More != crowd-1-30 {
			t.Fatalf("%s sees %d and %d more; want 30 and %d more", p.name, len(v.People), v.More, crowd-1-30)
		}
		if find(v.People, p) != nil {
			t.Fatalf("%s sees themselves", p.name)
		}
	}
}

func TestTheNearestAreTheOnesListed(t *testing.T) {
	ts := newServer(t, &clock{}, func(c *relay.Config) { c.RadarMax = 2 })
	me := newPhone(t, ts, "Me")
	near, mid, far := newPhone(t, ts, "Near"), newPhone(t, ts, "Mid"), newPhone(t, ts, "Far")
	far.radar("9yzgez3x") // a few cells away
	mid.radar("9yzgez3m")
	near.radar("9yzgez3k")
	got := me.radar("9yzgez3k")
	if len(got) != 2 || got[0].Name != "Near" {
		t.Fatalf("want the 2 nearest, closest first; got %+v", got)
	}
}

func TestAVoiceMessageFitsButAnythingBiggerIsRefused(t *testing.T) {
	ts := newServer(t, &clock{}, nil)
	a, b := newPhone(t, ts, "Ada"), newPhone(t, ts, "Ben")
	big := strings.Repeat("A", 80<<10) // a sealed 30-second clip is about this big
	if err := a.do("POST", "/v1/send", map[string]string{"to": b.device, "payload": big}, nil); err != nil {
		t.Fatalf("a voice-sized envelope should be accepted: %v", err)
	}
	if got := b.inbox(); len(got) != 1 || len(got[0].Payload) != len(big) {
		t.Fatalf("it should arrive whole; got %d envelopes", len(got))
	}
	err := a.do("POST", "/v1/send", map[string]string{"to": b.device, "payload": strings.Repeat("A", 100<<10)}, nil)
	if err == nil {
		t.Fatal("an envelope over the limit must be refused")
	}
}

func TestMicrophoneAndMediaAreAllowedOnlyForThisSite(t *testing.T) {
	ts := newServer(t, &clock{}, nil)
	res, err := http.Get(ts.URL + "/healthz")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	pp, csp := res.Header.Get("Permissions-Policy"), res.Header.Get("Content-Security-Policy")
	if !strings.Contains(pp, "microphone=(self)") || !strings.Contains(pp, "camera=()") {
		t.Fatalf("permissions policy: %s", pp)
	}
	if !strings.Contains(csp, "media-src 'self' blob:") || strings.Contains(csp, "unsafe-") {
		t.Fatalf("csp: %s", csp)
	}
}

func TestTheRadarSaysHowManyAreAroundWithoutSayingWho(t *testing.T) {
	ts := newServer(t, &clock{}, nil)
	me := newPhone(t, ts, "Me")
	// 13 phones about a kilometre away: too far for the radar, near enough to count
	lat, lon := geo.GeohashCenter("9yzgez3k")
	kmNorth := geo.Geohash(lat+0.009, lon, 8)
	for i := 0; i < 13; i++ {
		newPhone(t, ts, fmt.Sprintf("Far%d", i)).radar(kmNorth)
	}
	var v struct {
		People []person
		Around int
	}
	if err := me.do("POST", "/v1/radar", map[string]string{"name": "Me", "geohash": "9yzgez3k", "box_key": me.box, "bind": me.bind}, &v); err != nil {
		t.Fatal(err)
	}
	if len(v.People) != 0 || v.Around != 10 {
		t.Fatalf("want nobody listed and 'around' rounded down to 10; got %d listed, around %d", len(v.People), v.Around)
	}
}

// The operator can remove one phone: it can't be seen, send or report.
func TestABlockedPhoneIsOutButCanStillLeave(t *testing.T) {
	blocked := map[string]bool{}
	ts := newServer(t, nil, func(c *relay.Config) { c.Blocked = blocked })
	bad, ben := newPhone(t, ts, "Bad"), newPhone(t, ts, "Ben")
	bad.radar("9yzgez3k")
	if find(ben.radar("9yzgez3k"), bad) == nil {
		t.Fatal("before the block they see each other")
	}
	blocked[bad.device] = true
	if find(ben.radar("9yzgez3k"), bad) != nil {
		t.Fatal("a blocked phone must leave the radar at once")
	}
	wantCode(t, bad.do("POST", "/v1/radar", map[string]string{"name": "Bad", "geohash": "9yzgez3k", "box_key": bad.box, "bind": bad.bind}, nil), "blocked")
	wantCode(t, bad.send(ben, "hi"), "blocked")
	wantCode(t, bad.do("POST", "/v1/report", map[string]string{"about": ben.device}, nil), "blocked")
	if err := bad.do("DELETE", "/v1/radar", nil, nil); err != nil {
		t.Fatal(err)
	}
}

// Everyone in one neighbourhood, all on one Wi-Fi, polls at once, through several server
// instances sharing one database, as in production. The wide "people around"
// count must not make their transactions conflict: under load that
// turned radar calls into errors. Only Postgres has this problem.
func TestABusyNeighbourhoodDoesNotFightItself(t *testing.T) {
	url := os.Getenv("TAP_TEST_PG")
	if url == "" {
		t.Skip("set TAP_TEST_PG")
	}
	var servers []*httptest.Server
	for i := 0; i < 5; i++ {
		pg, err := store.OpenPostgres(t.Context(), url)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(pg.Close)
		cfg := relay.DefaultConfig()
		cfg.Logf = func(string, ...any) {}
		cfg.TrustProxy = true
		ts := httptest.NewServer(relay.New(cfg, pg))
		t.Cleanup(ts.Close)
		servers = append(servers, ts)
	}
	lat, lon := geo.GeohashCenter("9yzgez3k")
	var wg sync.WaitGroup
	errs := make(chan error, 1500)
	now := time.Now().UnixMilli() // a fresh address each run: this database is shared
	wifi := fmt.Sprintf("10.%d.%d.%d", now>>16&255, now>>8&255, now&255)
	for i := 0; i < 150; i++ {
		p := newPhone(t, servers[i%len(servers)], fmt.Sprintf("P%d", i))
		p.ip = wifi
		gh := geo.Geohash(lat+float64(i/12)*0.0015, lon+float64(i%12)*0.0015, 8)
		wg.Add(1)
		go func() {
			defer wg.Done()
			for k := 0; k < 10; k++ {
				if err := p.do("POST", "/v1/radar", map[string]string{"name": p.name, "geohash": gh, "box_key": p.box, "bind": p.bind}, nil); err != nil {
					errs <- err
				}
			}
		}()
	}
	wg.Wait()
	if len(errs) > 0 {
		t.Fatalf("%d of 1500 radar calls failed: %v", len(errs), <-errs)
	}
}
