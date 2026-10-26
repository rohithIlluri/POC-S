package ingest

import (
	"testing"
	"time"

	"github.com/rohithIlluri/POC-S/pocs/vitals/internal/strapdb"
)

// With no raw history records to detect sleep from, the night falls back to the old fixed
// window and says so, rather than silently pretending it was measured over sleep.
func TestNightSaysWhereItsReadingsCameFrom(t *testing.T) {
	db := open(t)
	day := time.Date(2026, 11, 8, 0, 0, 0, 0, utc)
	writeNight(t, db, day, 55)
	s, err := Summarize(db, "2026-11-08", strapdb.Profile{}, now)
	if err != nil {
		t.Fatal(err)
	}
	if s.Night.Window != "fixed 22:00-08:00" {
		t.Errorf("Window = %q, want the fixed fallback when no sleep was detected", s.Night.Window)
	}
	if s.Algo != SummaryVersion {
		t.Errorf("Algo = %d, want %d", s.Algo, SummaryVersion)
	}
}
