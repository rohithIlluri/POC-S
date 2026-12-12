package server_test

import (
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/rohithIlluri/POC-S/pocs/tap/backend/internal/server"
	"github.com/rohithIlluri/POC-S/pocs/tap/protocol"
	"github.com/rohithIlluri/POC-S/pocs/tap/sim"
)

type gameResp struct {
	Week    string `json:"week"`
	Playing bool   `json:"playing"`
	Me      struct {
		State       string `json:"state"`
		PatientZero bool   `json:"patient_zero"`
		Bites       int    `json:"bites"`
		Cures       int    `json:"cures"`
		Allies      int    `json:"allies"`
	} `json:"me"`
	Last *struct {
		TapID string `json:"tap_id"`
		Event string `json:"event"`
		Other string `json:"other"`
	} `json:"last"`
	TurnedBy string `json:"turned_by"`
	People   struct {
		Human  int `json:"human"`
		Zombie int `json:"zombie"`
		Immune int `json:"immune"`
	} `json:"people"`
}

func game(t *testing.T, ts *httptest.Server, p *sim.Phone) gameResp {
	t.Helper()
	v, _ := servers.Load(ts.URL)
	v.(*server.Server).Flush()
	var out gameResp
	if err := p.Do("GET", "/v1/game", nil, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

// tapAt taps two phones standing in the given geohash-7 cell.
func tapAt(t *testing.T, a, b *sim.Phone, gh string) {
	t.Helper()
	m := sim.DefaultMeasurement()
	m.Geohash = gh
	ra, _ := tapWith(t, a, b, m, m)
	mustMatch(t, ra)
}

var (
	arch   = protocol.Geohash(38.6247, -90.1848, 7) // St. Louis
	denver = protocol.Geohash(39.7392, -104.9903, 7)
)

// seed starts the outbreak in a cell and returns (patient zero, bitten).
func seed(t *testing.T, ts *httptest.Server, a, b *sim.Phone, gh string) (*sim.Phone, *sim.Phone) {
	t.Helper()
	tapAt(t, a, b, gh)
	if game(t, ts, a).Me.PatientZero {
		return a, b
	}
	return b, a
}

func TestFirstTapStartsOutbreak(t *testing.T) {
	ts := newServer(t, nil)
	a, b := onboard(t, ts, "Ada"), onboard(t, ts, "Ben")
	ra, _ := tap(t, a, b)
	tapID := mustMatch(t, ra).Receipt.TapID

	ga, gb := game(t, ts, a), game(t, ts, b)
	if ga.Me.PatientZero == gb.Me.PatientZero {
		t.Fatalf("exactly one patient zero: %+v / %+v", ga.Me, gb.Me)
	}
	zero, bitten := ga, gb
	if gb.Me.PatientZero {
		zero, bitten = gb, ga
	}
	if zero.Me.State != "zombie" || bitten.Me.State != "zombie" {
		t.Fatalf("both should be zombies: %s, %s", zero.Me.State, bitten.Me.State)
	}
	if zero.Me.Bites != 1 || zero.Last.Event != "patient_zero" || bitten.Last.Event != "bitten" {
		t.Fatalf("zero %+v %+v, bitten %+v", zero.Me, zero.Last, bitten.Last)
	}
	if zero.Last.TapID != tapID || bitten.Last.TapID != tapID {
		t.Fatalf("last move should name tap %s", tapID)
	}
	if bitten.TurnedBy == "" || zero.TurnedBy != "" {
		t.Fatalf("turned_by: zero %q, bitten %q", zero.TurnedBy, bitten.TurnedBy)
	}
	if zero.People.Zombie != 1 {
		t.Fatalf("zero should see one zombie among their people: %+v", zero.People)
	}
}

func TestImmunityCuresAndRebite(t *testing.T) {
	ts := newServer(t, nil)
	zero, bitten := seed(t, ts, onboard(t, ts, "Z"), onboard(t, ts, "V"), arch)
	h := mesh0(t, ts, "Ann", "Bo", "Cy", "Di")

	// Ann taps three different humans in a cell that already has its zombie.
	tapAt(t, h[0], h[1], arch)
	tapAt(t, h[0], h[2], arch)
	if g := game(t, ts, h[0]); g.Me.State != "human" || g.Me.Allies != 2 {
		t.Fatalf("after two allies: %+v", g.Me)
	}
	tapAt(t, h[0], h[1], arch) // a repeat ally doesn't count twice
	if g := game(t, ts, h[0]); g.Me.Allies != 2 {
		t.Fatalf("repeat tap counted: %+v", g.Me)
	}
	tapAt(t, h[0], h[3], arch)
	g := game(t, ts, h[0])
	if g.Me.State != "immune" || g.Last.Event != "immune" {
		t.Fatalf("Ann should be immune: %+v %+v", g.Me, g.Last)
	}

	// Immune Ann taps a zombie: cured, and the cured are immune too.
	tapAt(t, h[0], zero, arch)
	if g := game(t, ts, zero); g.Me.State != "immune" || g.Last.Event != "cured_by" {
		t.Fatalf("zero should be cured: %+v %+v", g.Me, g.Last)
	}
	if g := game(t, ts, h[0]); g.Me.State != "immune" || g.Me.Cures != 1 {
		t.Fatalf("Ann after curing: %+v", g.Me)
	}

	// Cured, Z can't be bitten again; the cure chains to the zombie Z made.
	tapAt(t, bitten, zero, arch)
	if g := game(t, ts, zero); g.Me.State != "immune" || g.Me.Cures != 1 || g.Last.Event != "cured" {
		t.Fatalf("Z should cure V: %+v %+v", g.Me, g.Last)
	}
	if g := game(t, ts, bitten); g.Me.State != "immune" {
		t.Fatalf("V should be cured: %+v", g.Me)
	}
	// Fresh zombies, from a second outbreak in Denver.
	bitten, _ = seed(t, ts, onboard(t, ts, "Y"), onboard(t, ts, "W"), denver)
	tapAt(t, bitten, h[2], denver) // Cy has one ally from Ann; a bite resets them
	if g := game(t, ts, h[2]); g.Me.State != "zombie" || g.Me.Allies != 0 || (g.TurnedBy != "Y" && g.TurnedBy != "W") {
		t.Fatalf("Cy should be bitten: %+v turned_by=%q", g.Me, g.TurnedBy)
	}
	// Zombies tapping zombies do nothing.
	tapAt(t, bitten, h[2], denver)
	if g := game(t, ts, h[2]); g.Me.State != "zombie" || g.Last.Event != "" {
		t.Fatalf("zombie-zombie tap changed something: %+v %+v", g.Me, g.Last)
	}
}

// mesh0 onboards people without tapping them together.
func mesh0(t *testing.T, ts *httptest.Server, names ...string) []*sim.Phone {
	out := make([]*sim.Phone, len(names))
	for i, n := range names {
		out[i] = onboard(t, ts, n)
	}
	return out
}

func TestOutbreakIsPerCell(t *testing.T) {
	ts := newServer(t, nil)
	zero, _ := seed(t, ts, onboard(t, ts, "Z"), onboard(t, ts, "V"), arch)
	a, b := onboard(t, ts, "A"), onboard(t, ts, "B")
	tapAt(t, a, b, arch) // St. Louis already has its zombie
	if game(t, ts, a).Me.State != "human" || game(t, ts, b).Me.State != "human" {
		t.Fatal("a second tap in a started cell must not seed another zombie")
	}
	c, d := onboard(t, ts, "C"), onboard(t, ts, "D")
	tapAt(t, c, d, denver)
	if gc, gd := game(t, ts, c), game(t, ts, d); gc.Me.PatientZero == gd.Me.PatientZero {
		t.Fatal("Denver's first tap should start its own outbreak")
	}
	// A zombie travelling to a fresh cell brings the outbreak with them: no new patient zero.
	e := onboard(t, ts, "E")
	tapAt(t, zero, e, protocol.Geohash(41.8781, -87.6298, 7))
	if g := game(t, ts, e); g.Me.PatientZero || g.Me.State != "zombie" {
		t.Fatalf("E in Chicago: %+v", g.Me)
	}
}

func TestSittingOut(t *testing.T) {
	ts := newServer(t, nil)
	a, b := onboard(t, ts, "A"), onboard(t, ts, "B")
	if err := a.Do("PUT", "/v1/game", map[string]bool{"playing": false}, nil); err != nil {
		t.Fatal(err)
	}
	tapAt(t, a, b, arch)
	if g := game(t, ts, b); g.Me.State != "human" || g.Last != nil {
		t.Fatalf("a tap with someone sitting out must do nothing: %+v", g)
	}
	if g := game(t, ts, a); g.Playing {
		t.Fatal("playing should be false")
	}
	// It didn't use up the cell's outbreak either.
	c := onboard(t, ts, "C")
	tapAt(t, b, c, arch)
	if gb, gc := game(t, ts, b), game(t, ts, c); gb.Me.State != "zombie" || gc.Me.State != "zombie" {
		t.Fatal("the cell's first playing tap should start the outbreak")
	}
	// Sitting out hides you from others' counts and theirs from you.
	if g := game(t, ts, b); g.People.Human+g.People.Zombie+g.People.Immune != 1 {
		t.Fatalf("B should count only C: %+v", g.People)
	}
	for _, grp := range peopleWithGame(t, b).Groups {
		for _, p := range grp.People {
			if p.Name == "A" && p.Game != "" {
				t.Fatalf("A sits out but shows as %q", p.Game)
			}
			if p.Name == "C" && p.Game != "zombie" {
				t.Fatalf("C should show as zombie, got %q", p.Game)
			}
		}
	}
}

type peopleGame struct {
	Groups []struct {
		People []struct {
			Name string `json:"display_name"`
			Game string `json:"game"`
		} `json:"people"`
	} `json:"groups"`
}

func peopleWithGame(t *testing.T, p *sim.Phone) peopleGame {
	t.Helper()
	var out peopleGame
	if err := p.Do("GET", "/v1/people", nil, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestNewWeekEveryoneIsHuman(t *testing.T) {
	c := &clock{}
	ts := newServer(t, func(cfg *server.Config) { cfg.Now = c.Now })
	a, b := onboard(t, ts, "A"), onboard(t, ts, "B")
	tapAt(t, a, b, arch)
	first := game(t, ts, a).Week
	c.Advance(7 * 24 * time.Hour)
	g := game(t, ts, a)
	if g.Week == first || g.Me.State != "human" || g.Me.PatientZero || g.People.Zombie != 0 {
		t.Fatalf("new week should reset: %+v", g)
	}
	tapAt(t, a, b, arch) // and the cell gets a fresh outbreak
	if game(t, ts, a).Me.State != "zombie" {
		t.Fatal("first tap of the new week should start a new outbreak")
	}
}

func TestOutbreakExportAndDeletion(t *testing.T) {
	ts := newServer(t, nil)
	zero, bitten := seed(t, ts, onboard(t, ts, "Z"), onboard(t, ts, "V"), arch)
	if body := rawGet(t, bitten, "/v1/me/export"); !strings.Contains(body, `"outbreak"`) || !strings.Contains(body, `"zombie"`) {
		t.Fatalf("export should include Outbreak history: %s", body)
	}
	if err := zero.Do("DELETE", "/v1/me", nil, nil); err != nil {
		t.Fatal(err)
	}
	g := game(t, ts, bitten)
	if g.TurnedBy != "" || (g.Last != nil && g.Last.Other != "") {
		t.Fatalf("a deleted account must not be named: %+v", g)
	}
}
