package strapdb

import (
	"testing"
	"time"

	bolt "go.etcd.io/bbolt"
)

// Time-ordered writes must fill their pages. bbolt's default leaves them about
// half empty, which doubled the size of the database for append-only data.
func TestAppendOnlyBucketsFillTheirPages(t *testing.T) {
	d := open(t)
	start := time.Date(2026, 11, 8, 0, 0, 0, 0, time.UTC)
	for batch := 0; batch < 40; batch++ { // many small transactions, like live ingestion
		var samples []Sample
		var recs []Record
		for i := 0; i < 500; i++ {
			n := batch*500 + i
			samples = append(samples, Sample{Time: start.Add(time.Duration(n) * time.Second), HR: uint8(60 + n%30), Source: History})
			recs = append(recs, Record{Number: uint32(1000 + n), Body: make([]byte, 96)})
		}
		if err := d.SaveBurst(recs, samples, nil, SyncState{LastRecord: recs[len(recs)-1].Number}); err != nil {
			t.Fatal(err)
		}
	}
	d.b.View(func(tx *bolt.Tx) error {
		for _, name := range [][]byte{bHR, bRecords} {
			s := tx.Bucket(name).Stats()
			used := float64(s.LeafInuse) / float64(s.LeafAlloc)
			if used < 0.85 {
				t.Errorf("%s: leaf pages are %.0f%% full, want at least 85%% (default bbolt gives about 50%%)", name, used*100)
			}
		}
		return nil
	})
}
