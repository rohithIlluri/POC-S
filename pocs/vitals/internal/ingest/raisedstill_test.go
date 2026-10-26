package ingest

import (
	"encoding/binary"
	"math"
	"testing"
	"time"

	"github.com/rohithIlluri/POC-S/pocs/vitals/internal/strapdb"
)

// stillRecords stores one record a second for the given minutes at a steady heart rate and movement.
func stillRecords(t *testing.T, db *strapdb.DB, number *uint32, start time.Time, minutes int, hr byte, move float32) {
	t.Helper()
	var recs []strapdb.Record
	for i := 0; i < minutes*60; i++ {
		b := make([]byte, 96)
		b[0], b[1], b[2] = 0x2F, 24, 5
		binary.LittleEndian.PutUint32(b[3:], *number)
		binary.LittleEndian.PutUint32(b[7:], uint32(start.Add(time.Duration(i)*time.Second).Unix()))
		b[17] = hr
		binary.LittleEndian.PutUint32(b[32:], math.Float32bits(move))
		recs = append(recs, strapdb.Record{Number: *number, Body: b})
		*number++
	}
	if err := db.PutRecords(recs); err != nil {
		t.Fatal(err)
	}
}

func TestRaisedStillFindsAHighHeartRateWithAQuietWristOnly(t *testing.T) {
	db := open(t)
	t0 := time.Date(2026, 10, 25, 9, 0, 0, 0, utc)
	n := uint32(1000)
	stillRecords(t, db, &n, t0, 30, 92, 0.02)                      // calm: not raised
	stillRecords(t, db, &n, t0.Add(30*time.Minute), 25, 130, 0.03) // raised, wrist quiet: the one to find
	stillRecords(t, db, &n, t0.Add(55*time.Minute), 30, 135, 0.40) // raised, wrist moving: exercise, not reported
	stillRecords(t, db, &n, t0.Add(85*time.Minute), 5, 130, 0.03)  // raised and quiet, but too short
	eps, load, err := RaisedStill(db, t0, t0.Add(4*time.Hour), 60, 188)
	if err != nil {
		t.Fatal(err)
	}
	if len(eps) != 1 {
		t.Fatalf("found %d stretches %+v, want 1", len(eps), eps)
	}
	e := eps[0]
	if e.Minutes < 24 || e.Minutes > 26 || math.Abs(e.AvgHR-130) > 1 || e.PeakHR != 130 {
		t.Errorf("stretch %+v, want about 25 minutes at 130", e)
	}
	if got := time.UnixMilli(e.StartMs).UTC(); !got.Equal(t0.Add(30 * time.Minute)) {
		t.Errorf("starts %v, want 09:30", got)
	}
	if load < 24*2 || load > 26*3 { // 130 bpm is zone 2 on a reserve of 60..188 (55% of reserve)
		t.Errorf("load %.0f, want about 50 (25 minutes in zone 2)", load)
	}
}

func TestRaisedStillNeedsAPlausibleRestingRate(t *testing.T) {
	db := open(t)
	if eps, _, err := RaisedStill(db, time.Unix(0, 0), time.Unix(1, 0), 150, 188); err != nil || len(eps) != 0 {
		t.Errorf("eps %v err %v, want nothing for an implausible resting rate", eps, err)
	}
}
