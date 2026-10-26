package ingest

import (
	"testing"
	"time"

	"github.com/rohithIlluri/POC-S/pocs/vitals/internal/strapdb"
)

func putHR(t *testing.T, db *strapdb.DB, from time.Time, minutes int, hr uint8) {
	t.Helper()
	var s []strapdb.Sample
	for i := 0; i < minutes*60; i++ {
		s = append(s, strapdb.Sample{Time: from.Add(time.Duration(i) * time.Second), HR: hr, Source: strapdb.History})
	}
	if err := db.PutSamples(s); err != nil {
		t.Fatal(err)
	}
}

func TestATagIsMeasuredAgainstTheHeartRateBeforeIt(t *testing.T) {
	db := open(t)
	t0 := time.Date(2026, 10, 25, 12, 0, 0, 0, utc)
	putHR(t, db, t0.Add(-30*time.Minute), 30, 70) // before: 70
	putHR(t, db, t0, 10, 70)                      // the first minutes after change nothing
	putHR(t, db, t0.Add(10*time.Minute), 20, 88)  // then the heart speeds up
	putHR(t, db, t0.Add(30*time.Minute), 60, 72)  // and settles
	tag := strapdb.Tag{ID: "a", StartMs: t0.UnixMilli(), EndMs: t0.UnixMilli(), Kind: "caffeine"}
	effs, kinds, err := TagEffects(db, []strapdb.Tag{tag}, t0.Add(3*time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	e := effs[0]
	if !e.Ok || !e.Clean || e.Baseline < 69.9 || e.Baseline > 70.1 || e.Delta < 17.5 || e.Delta > 18.1 || e.MinutesToPeak != 10 {
		t.Fatalf("effect %+v, want baseline 70, rise 18 bpm peaking 10 minutes in", e)
	}
	if len(kinds) != 1 || kinds[0].Kind != "caffeine" || kinds[0].N != 1 {
		t.Fatalf("kinds %+v", kinds)
	}
}

func TestATagTooRecentOrWithoutABaselineHasNoResponseYet(t *testing.T) {
	db := open(t)
	t0 := time.Date(2026, 10, 25, 12, 0, 0, 0, utc)
	putHR(t, db, t0.Add(-30*time.Minute), 60, 70)
	young := strapdb.Tag{ID: "y", StartMs: t0.UnixMilli(), Kind: "nicotine"}
	effs, _, _ := TagEffects(db, []strapdb.Tag{young}, t0.Add(5*time.Minute))
	if effs[0].Ok || effs[0].Why == "" {
		t.Errorf("%+v: a five-minute-old tag has no response to read", effs[0])
	}
	bare := strapdb.Tag{ID: "b", StartMs: t0.Add(-5 * time.Hour).UnixMilli(), Kind: "stress"}
	effs, _, _ = TagEffects(db, []strapdb.Tag{bare}, t0.Add(time.Hour))
	if effs[0].Ok || effs[0].Why == "" {
		t.Errorf("%+v: a tag with no heart rate around it has no response", effs[0])
	}
}

func TestTagsCloseTogetherAreNotAveragedIntoAKind(t *testing.T) {
	db := open(t)
	t0 := time.Date(2026, 10, 25, 12, 0, 0, 0, utc)
	putHR(t, db, t0.Add(-30*time.Minute), 180, 75)
	a := strapdb.Tag{ID: "a", StartMs: t0.UnixMilli(), Kind: "caffeine"}
	b := strapdb.Tag{ID: "b", StartMs: t0.Add(20 * time.Minute).UnixMilli(), Kind: "nicotine"}
	effs, kinds, _ := TagEffects(db, []strapdb.Tag{a, b}, t0.Add(4*time.Hour))
	if effs[0].Clean || effs[1].Clean || len(kinds) != 0 {
		t.Errorf("effects %+v kinds %+v: two tags 20 minutes apart muddy each other and must not be averaged", effs, kinds)
	}
}
