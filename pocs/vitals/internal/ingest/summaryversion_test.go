package ingest

import (
	"testing"
	"time"

	"github.com/rohithIlluri/POC-S/pocs/vitals/internal/strapdb"
)

// A cached summary made by another version of the methods must not be served.
func TestStaleCachedSummaryIsRecomputed(t *testing.T) {
	db := open(t)
	day := time.Date(2026, 11, 5, 0, 0, 0, 0, utc)
	if err := db.PutSamples([]strapdb.Sample{{Time: day.Add(10 * time.Hour), HR: 80}}); err != nil {
		t.Fatal(err)
	}
	stale := DaySummary{Algo: SummaryVersion - 1, Day: "2026-11-05", Samples: 999}
	if err := db.PutDay("2026-11-05", stale); err != nil {
		t.Fatal(err)
	}
	got, err := Day(db, "2026-11-05", strapdb.Profile{}, now)
	if err != nil {
		t.Fatal(err)
	}
	if got.Samples != 1 || got.Algo != SummaryVersion {
		t.Errorf("served a stale cache: %+v", got)
	}
	// and the fresh result is what gets cached next time
	again, _ := Day(db, "2026-11-05", strapdb.Profile{}, now)
	if again.Samples != 1 || again.Algo != SummaryVersion {
		t.Errorf("the recomputed summary was not cached: %+v", again)
	}
}
