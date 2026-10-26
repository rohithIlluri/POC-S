package ingest

import (
	"math"
	"testing"
	"time"

	"github.com/rohithIlluri/POC-S/pocs/vitals/internal/strapdb"
)

// The strap stops recording when taken off the wrist, so the gap in the samples is the time
// it was off. It must show up as not recorded, not silently vanish.
func TestAGapInTheSamplesIsReportedAsNotRecorded(t *testing.T) {
	db := open(t)
	start := time.Date(2026, 11, 8, 10, 0, 0, 0, utc)
	var s []strapdb.Sample
	add := func(from time.Time, secs int) {
		for i := 0; i < secs; i++ {
			s = append(s, strapdb.Sample{Time: from.Add(time.Duration(i) * time.Second), HR: 70, Source: strapdb.History})
		}
	}
	add(start, 600)                                     // 10 minutes recorded
	add(start.Add(600*time.Second+15*time.Minute), 600) // a 15-minute gap, then 10 more minutes
	if err := db.PutSamples(s); err != nil {
		t.Fatal(err)
	}
	sum, err := Summarize(db, "2026-11-08", strapdb.Profile{}, now)
	if err != nil {
		t.Fatal(err)
	}
	if math.Abs(sum.NotRecordedMinutes-15) > 0.1 {
		t.Errorf("NotRecordedMinutes = %.2f, want 15", sum.NotRecordedMinutes)
	}
	if sum.Minutes < 19.5 || sum.Minutes > 20.5 {
		t.Errorf("worn minutes = %.2f, want about 20: the gap must not count as worn", sum.Minutes)
	}
}

func TestContinuousRecordingHasNoGap(t *testing.T) {
	db := open(t)
	start := time.Date(2026, 11, 8, 10, 0, 0, 0, utc)
	var s []strapdb.Sample
	for i := 0; i < 1800; i++ {
		s = append(s, strapdb.Sample{Time: start.Add(time.Duration(i) * time.Second), HR: 70, Source: strapdb.History})
	}
	if err := db.PutSamples(s); err != nil {
		t.Fatal(err)
	}
	sum, _ := Summarize(db, "2026-11-08", strapdb.Profile{}, now)
	if sum.NotRecordedMinutes != 0 {
		t.Errorf("NotRecordedMinutes = %.2f for an unbroken recording", sum.NotRecordedMinutes)
	}
}
