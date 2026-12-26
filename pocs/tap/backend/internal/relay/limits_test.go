package relay_test

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/rohithIlluri/POC-S/pocs/tap/backend/internal/relay"
	"github.com/rohithIlluri/POC-S/pocs/tap/geo"
)

func (p *phone) see(gh string) (people []person, more int, err error) {
	var v struct {
		People []person
		More   int
	}
	err = p.do("POST", "/v1/radar", map[string]string{"name": p.name, "geohash": gh, "box_key": p.box, "bind": p.bind}, &v)
	return v.People, v.More, err
}

const spot = "9yzgez3k"

func on(p *phone, ip string) *phone { p.ip = ip; return p }

func TestAFloodFromOneNetworkCannotPushOthersOffTheRadar(t *testing.T) {
	ts := newServer(t, &clock{}, nil)
	for i := 0; i < 60; i++ { // right on top of the target, closer than anyone real
		on(newPhone(t, ts, fmt.Sprintf("Fake%d", i)), "203.0.113.9").radar(spot)
	}
	lat, lon := geo.GeohashCenter(spot)
	for i := 0; i < 15; i++ {
		newPhone(t, ts, fmt.Sprintf("Real%d", i)).radar(geo.Geohash(lat+0.0006, lon, 8))
	}
	people, more, err := newPhone(t, ts, "Me").see(spot)
	if err != nil {
		t.Fatal(err)
	}
	real := 0
	for _, p := range people {
		if strings.HasPrefix(p.Name, "Real") {
			real++
		}
	}
	if real != 15 || len(people) != 30 || more != 45 {
		t.Fatalf("want all 15 real people among 30 listed and 45 more; got %d of %d, %d more", real, len(people), more)
	}
}

// Everyone at a party is on the venue's Wi-Fi: one address, and nothing wrong.
func TestAPartyOnOneWiFiWorks(t *testing.T) {
	ts := newServer(t, &clock{}, nil)
	var last *phone
	for i := 0; i < 200; i++ {
		last = on(newPhone(t, ts, fmt.Sprintf("P%d", i)), "198.51.100.7")
		if _, _, err := last.see(spot); err != nil {
			t.Fatalf("guest %d: %v", i, err)
		}
	}
	people, more, err := last.see(spot)
	if err != nil || len(people) != 30 || more != 169 {
		t.Fatalf("want a full radar of 30 and 169 more; got %d, %d, %v", len(people), more, err)
	}
}

func TestOneNetworkCanOnlyHaveSoManyPhonesOnTheRadar(t *testing.T) {
	c := &clock{}
	ts := newServer(t, c, func(cfg *relay.Config) { cfg.Limits.NetPhones = 3 })
	var ps []*phone
	for i := 0; i < 4; i++ {
		p := on(newPhone(t, ts, "P"), "203.0.113.9")
		p.clock = c.Now
		ps = append(ps, p)
	}
	for _, p := range ps[:3] {
		p.radar(spot)
	}
	_, _, err := ps[3].see(spot)
	wantCode(t, err, "network_full")
	ps[0].radar(spot) // those already on stay on
	on(ps[3], "203.0.113.10").radar(spot)
	c.Advance(31 * time.Second) // everyone left
	on(ps[3], "203.0.113.9").radar(spot)
}

func TestJumpingAroundTheMapIsLimitedButTravellingIsNot(t *testing.T) {
	c := &clock{}
	ts := newServer(t, c, func(cfg *relay.Config) { cfg.Limits.PhoneArrivals = 3 })
	lat, lon := geo.GeohashCenter(spot)

	train := newPhone(t, ts, "Train")
	train.clock = c.Now
	for i := 0; i < 30; i++ { // 300 km/h, reporting every 4 seconds
		if _, _, err := train.see(geo.Geohash(lat+float64(i)*0.003, lon, 8)); err != nil {
			t.Fatalf("a fast train, update %d: %v", i, err)
		}
		c.Advance(4 * time.Second)
	}

	spy := newPhone(t, ts, "Spy")
	spy.clock = c.Now
	city := func(i int) string { return geo.Geohash(lat+float64(i), lon, 8) }
	for i := 0; i < 3; i++ {
		if _, _, err := spy.see(city(i)); err != nil {
			t.Fatal(err)
		}
	}
	_, _, err := spy.see(city(3))
	wantCode(t, err, "rate_limited")
	// Turning the radar off in between doesn't wipe the slate.
	_ = spy.do("DELETE", "/v1/radar", nil, nil)
	_, _, err = spy.see(city(4))
	wantCode(t, err, "rate_limited")
	c.Advance(11 * time.Minute)
	if _, _, err := spy.see(city(5)); err != nil {
		t.Fatalf("a new window: %v", err)
	}
}

func TestOneNetworkCannotReportSomeoneOffTheRadarAlone(t *testing.T) {
	ts := newServer(t, nil, nil)
	zed, ada := newPhone(t, ts, "Zed"), newPhone(t, ts, "Ada")
	zed.radar(spot)
	report := func(ip string) {
		if err := on(newPhone(t, ts, "R"), ip).do("POST", "/v1/report", map[string]string{"about": zed.device}, nil); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 8; i++ {
		report(fmt.Sprintf("2001:db8:1:2::%d", i+1)) // one IPv6 home, eight addresses
	}
	if find(ada.radar(spot), zed) == nil {
		t.Fatal("eight reports from one network hid him")
	}
	report("192.0.2.44")
	if find(ada.radar(spot), zed) != nil {
		t.Fatal("a second network agreed, so he should be hidden")
	}
}

func TestSendingLimitsPerNetworkAndPerByte(t *testing.T) {
	ts := newServer(t, nil, func(cfg *relay.Config) {
		cfg.Limits.NetMailMin, cfg.Limits.PhoneBytesMin = 5, 150_000
	})
	ben := newPhone(t, ts, "Ben")
	clip := strings.Repeat("A", 70_000)
	ada := newPhone(t, ts, "Ada")
	for i := 0; i < 2; i++ {
		if err := ada.send(ben, clip); err != nil {
			t.Fatal(err)
		}
	}
	wantCode(t, ada.send(ben, clip), "rate_limited")
	if err := ada.send(ben, "text still goes"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 5; i++ { // a new key each time doesn't help
		if err := on(newPhone(t, ts, "K"), "203.0.113.9").send(ben, "x"); err != nil {
			t.Fatal(err)
		}
	}
	wantCode(t, on(newPhone(t, ts, "K"), "203.0.113.9").send(ben, "x"), "rate_limited")
}

// If the address can't be read, everybody must not end up in one "network".
func TestAnUnknownAddressIsNotOneBigNetwork(t *testing.T) {
	for _, trust := range []bool{true, false} {
		ts := newServer(t, nil, func(cfg *relay.Config) { cfg.TrustProxy = trust; cfg.Limits.NetPhones = 1 })
		for i := 0; i < 3; i++ {
			ip := "" // the proxy sent no address
			if !trust {
				ip = "198.51.100.1" // or there's a proxy nobody configured
			}
			if _, _, err := on(newPhone(t, ts, "P"), ip).see(spot); err != nil {
				t.Fatalf("trust=%v: %v", trust, err)
			}
		}
	}
}

// An address in front of the proxy's own is the caller's invention.
func TestAMadeUpAddressIsIgnored(t *testing.T) {
	ts := newServer(t, nil, func(cfg *relay.Config) { cfg.Limits.NetPhones = 1 })
	on(newPhone(t, ts, "A"), "1.1.1.1, 203.0.113.9").radar(spot)
	_, _, err := on(newPhone(t, ts, "B"), "2.2.2.2, 203.0.113.9").see(spot)
	wantCode(t, err, "network_full")
}
