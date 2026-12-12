package server_test

import (
	"testing"
	"time"

	"github.com/rohithIlluri/POC-S/pocs/tap/backend/internal/server"
	"github.com/rohithIlluri/POC-S/pocs/tap/protocol"
	"github.com/rohithIlluri/POC-S/pocs/tap/sim"
)

// Spots around the Gateway Arch: arch and steps are about 25 m apart,
// lawn about 80 m from the arch, and the far spot is 3 km away.
var (
	atArch  = protocol.Geohash(38.62470, -90.18480, 8)
	atSteps = protocol.Geohash(38.62490, -90.18470, 8)
	atLawn  = protocol.Geohash(38.62540, -90.18480, 8)
	farAway = protocol.Geohash(38.65000, -90.20000, 8)
)

type radarPerson struct {
	UserID   string `json:"user_id"`
	Name     string `json:"display_name"`
	Near     string `json:"near"`
	State    string `json:"state"`
	TapCount int    `json:"tap_count"`
	Game     string `json:"game"`
}

type radarView struct {
	People  []radarPerson `json:"people"`
	Matches []struct {
		TapID    string            `json:"tap_id"`
		TapCount int               `json:"tap_count"`
		Peer     map[string]string `json:"peer"`
	} `json:"matches"`
}

func radar(t *testing.T, p *sim.Phone, gh string) radarView {
	t.Helper()
	var v radarView
	if err := p.Do("POST", "/v1/radar", map[string]string{"device_id": p.DeviceID, "geohash": gh}, &v); err != nil {
		t.Fatalf("%s radar: %v", p.Name, err)
	}
	return v
}

func radarTap(p, other *sim.Phone) (map[string]any, error) {
	var out map[string]any
	err := p.Do("POST", "/v1/radar/tap", map[string]string{"user_id": other.UserID, "device_id": p.DeviceID}, &out)
	return out, err
}

func find(v radarView, p *sim.Phone) *radarPerson {
	for i := range v.People {
		if v.People[i].UserID == p.UserID {
			return &v.People[i]
		}
	}
	return nil
}

func TestRadarConnectsWhenBothTap(t *testing.T) {
	ts := newServer(t, nil)
	a, b := onboard(t, ts, "Ada"), onboard(t, ts, "Ben")
	radar(t, a, atArch)
	v := radar(t, b, atSteps)
	if pa := find(v, a); pa == nil || pa.Near != "here" || pa.State != "" || pa.TapCount != 0 {
		t.Fatalf("Ben should see Ada right here: %+v", v)
	}
	if res, err := radarTap(a, b); err != nil || res["status"] != "waiting" {
		t.Fatalf("first tap waits: %v %v", res, err)
	}
	if pb := find(radar(t, a, atArch), b); pb.State != "sent" {
		t.Fatalf("Ada sees her tap pending: %+v", pb)
	}
	if pa := find(radar(t, b, atSteps), a); pa.State != "received" {
		t.Fatalf("Ben sees Ada tapped him: %+v", pa)
	}
	res, err := radarTap(b, a)
	if err != nil || res["status"] != "matched" || res["tap_count"] != float64(1) {
		t.Fatalf("tapping back connects: %v %v", res, err)
	}
	tapID := res["receipt"].(map[string]any)["tap_id"].(string)
	// Ada finds out on her next radar refresh.
	v = radar(t, a, atArch)
	if len(v.Matches) != 1 || v.Matches[0].TapID != tapID || v.Matches[0].Peer["display_name"] != "Ben" {
		t.Fatalf("Ada's match: %+v", v.Matches)
	}
	if pb := find(v, b); pb.State != "" || pb.TapCount != 1 || pb.Game == "" {
		t.Fatalf("Ben is now a connection with a visible side: %+v", pb)
	}
	// The tap was played before Ben's answer: one of them started the outbreak.
	g, err := a.GameAfter(tapID, time.Second)
	if err != nil || g.Last.TapID != tapID {
		t.Fatalf("game: %+v %v", g, err)
	}
	var people struct {
		Total int `json:"total"`
	}
	if err := a.Do("GET", "/v1/people", nil, &people); err != nil || people.Total != 1 {
		t.Fatalf("people: %+v %v", people, err)
	}
	// Tapping again later is another tap between the same two people.
	radarTap(a, b)
	if res, _ := radarTap(b, a); res["tap_count"] != float64(2) {
		t.Fatalf("second tap: %v", res)
	}
}

func TestRadarIsFairAndSafe(t *testing.T) {
	c := &clock{}
	ts := newServer(t, func(cfg *server.Config) { cfg.Now = c.Now })
	a, b, far, x := onboard(t, ts, "Ada"), onboard(t, ts, "Ben"), onboard(t, ts, "Far"), onboard(t, ts, "Xan")

	wantCode(t, a.Do("POST", "/v1/radar", map[string]string{"device_id": a.DeviceID, "geohash": "9yzg"}, nil), "bad_geohash")
	wantCode(t, b.Do("POST", "/v1/radar", map[string]string{"device_id": a.DeviceID, "geohash": atArch}, nil), "device_unknown")
	_, err := radarTap(a, b)
	wantCode(t, err, "radar_off") // you can't tap anyone without being visible yourself

	radar(t, b, atLawn)
	radar(t, far, farAway)
	v := radar(t, a, atArch)
	if pb := find(v, b); pb == nil || pb.Near != "nearby" {
		t.Fatalf("Ben on the lawn is nearby: %+v", v)
	}
	if find(v, far) != nil {
		t.Fatalf("3 km away is off the radar: %+v", v)
	}
	if find(radar(t, x, atSteps), a) == nil {
		t.Fatal("Xan should see Ada")
	}
	_, err = radarTap(a, a)
	wantCode(t, err, "self_tap")
	_, err = radarTap(a, far)
	wantCode(t, err, "not_nearby")

	// Closing the radar takes you off it and withdraws your taps.
	radarTap(b, a)
	if err := b.Do("DELETE", "/v1/radar", nil, nil); err != nil {
		t.Fatal(err)
	}
	if find(radar(t, a, atArch), b) != nil {
		t.Fatal("Ben closed his radar but is still on Ada's")
	}
	radar(t, b, atLawn)
	if pb := find(radar(t, a, atArch), b); pb.State != "" {
		t.Fatalf("Ben's tap should have been withdrawn: %+v", pb)
	}

	// Turning a tap down clears it.
	radarTap(b, a)
	if err := a.Do("DELETE", "/v1/radar/tap/"+b.UserID, nil, nil); err != nil {
		t.Fatal(err)
	}
	if pb := find(radar(t, a, atArch), b); pb.State != "" {
		t.Fatalf("declined tap still shows: %+v", pb)
	}

	// A tap left unanswered expires.
	radarTap(b, a)
	for i := 0; i < 11; i++ { // keep both visible while 5.5 minutes pass
		c.Advance(30 * time.Second)
		radar(t, a, atArch)
		radar(t, b, atLawn)
	}
	if res, _ := radarTap(a, b); res["status"] != "waiting" {
		t.Fatalf("an expired tap must not connect: %v", res)
	}

	// Leaving without closing: presence goes stale.
	radar(t, x, atSteps)
	c.Advance(31 * time.Second)
	radar(t, a, atArch)
	if find(radar(t, a, atArch), x) != nil {
		t.Fatal("Xan went quiet 31 s ago and should be off the radar")
	}

	// Blocked people never see each other, and can't tap.
	radar(t, x, atSteps)
	if err := a.Do("POST", "/v1/blocks", map[string]string{"user_id": x.UserID}, nil); err != nil {
		t.Fatal(err)
	}
	if find(radar(t, x, atSteps), a) != nil || find(radar(t, a, atArch), x) != nil {
		t.Fatal("blocked people see each other")
	}
	_, err = radarTap(x, a)
	wantCode(t, err, "not_nearby")
}

func TestRadarTapsAreRateLimited(t *testing.T) {
	ts := newServer(t, func(cfg *server.Config) { cfg.PingsPerHour = 2 })
	a := onboard(t, ts, "Ada")
	others := []*sim.Phone{onboard(t, ts, "B"), onboard(t, ts, "C"), onboard(t, ts, "D")}
	for _, o := range others {
		radar(t, o, atSteps)
	}
	radar(t, a, atArch)
	for _, o := range others[:2] {
		if _, err := radarTap(a, o); err != nil {
			t.Fatal(err)
		}
	}
	_, err := radarTap(a, others[2])
	wantCode(t, err, "rate_limited")
}
