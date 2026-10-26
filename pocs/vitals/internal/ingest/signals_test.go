package ingest

import (
	"encoding/binary"
	"math"
	"testing"
	"time"

	"github.com/rohithIlluri/POC-S/pocs/vitals/internal/strapdb"
)

// fullRecord builds a version-24 / kind-5 heart record with the fields the signals reader uses.
func fullRecord(number uint32, at time.Time, hr byte, move float32, tempTenths uint16, state byte, rr ...uint16) []byte {
	b := make([]byte, 96)
	b[0], b[1], b[2] = 0x2F, 24, 5
	binary.LittleEndian.PutUint32(b[3:], number)
	binary.LittleEndian.PutUint32(b[7:], uint32(at.Unix()))
	b[17], b[18] = hr, byte(len(rr))
	for i, v := range rr {
		binary.LittleEndian.PutUint16(b[19+2*i:], v)
	}
	binary.LittleEndian.PutUint32(b[32:], math.Float32bits(move))
	binary.LittleEndian.PutUint16(b[72:], tempTenths)
	b[80] = state << 4
	return b
}

func TestSignalsRollUpPerStepAndKeepGaps(t *testing.T) {
	db := open(t)
	start := time.Date(2026, 11, 8, 3, 0, 0, 0, utc)
	var recs []strapdb.Record
	n := uint32(1000)
	add := func(minute int, hr byte, move float32, temp uint16, state byte) {
		for s := 0; s < 60; s++ {
			recs = append(recs, strapdb.Record{Number: n, Body: fullRecord(n, start.Add(time.Duration(minute*60+s)*time.Second), hr, move, temp, state, 900)})
			n++
		}
	}
	add(0, 60, 0.01, 335, 2) // minute 0: asleep, still, 33.5 C
	add(1, 80, 0.50, 340, 0) // minute 1: awake, moving
	// minute 2 is missing: the strap was off the wrist
	add(3, 0, 0.02, 280, 3) // minute 3: no heart rate yet (optical not locked), cool strap
	if err := db.PutRecords(recs); err != nil {
		t.Fatal(err)
	}
	sig, err := ReadSignals(db, start, start.Add(5*time.Minute), time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	if len(sig.T) != 3 {
		t.Fatalf("%d steps, want 3 (minute 2 had no records so it must be absent): %v", len(sig.T), sig.T)
	}
	if sig.T[0] != start.UnixMilli() || sig.T[1] != start.Add(time.Minute).UnixMilli() || sig.T[2] != start.Add(3*time.Minute).UnixMilli() {
		t.Errorf("step starts %v: the gap at minute 2 must show as a jump", sig.T)
	}
	if sig.HR[0] != 60 || sig.HR[1] != 80 || sig.HR[2] != 0 {
		t.Errorf("HR %v, want [60 80 0]: a minute with no valid heart rate reads 0", sig.HR)
	}
	if sig.HRMin[1] != 80 || sig.HRMax[1] != 80 {
		t.Errorf("HR min/max %v %v", sig.HRMin, sig.HRMax)
	}
	if math.Abs(sig.Move[1]-0.5) > 0.001 || math.Abs(sig.MoveX[0]-0.01) > 0.001 {
		t.Errorf("movement %v / max %v", sig.Move, sig.MoveX)
	}
	if sig.Temp[0] != 33.5 || sig.Temp[2] != 28.0 {
		t.Errorf("temperature %v, want [33.5 34 28]", sig.Temp)
	}
	if sig.State[0] != 2 || sig.State[1] != 0 || sig.State[2] != 3 {
		t.Errorf("state %v, want [2 0 3]", sig.State)
	}
	if sig.N[0] != 60 || sig.RR[0] != 60 {
		t.Errorf("n %v rr %v, want 60 each", sig.N, sig.RR)
	}
}

func TestSignalsRejectsAnUnreasonableWindow(t *testing.T) {
	db := open(t)
	start := time.Date(2026, 11, 8, 0, 0, 0, 0, utc)
	if _, err := ReadSignals(db, start, start.Add(-time.Hour), time.Minute); err == nil {
		t.Error("from after to was accepted")
	}
	if _, err := ReadSignals(db, start, start.Add(400*24*time.Hour), time.Second); err == nil {
		t.Error("a window of 400 days at 1 s steps was accepted")
	}
}

func TestBeatsGiveAdjacentPairsAndThePoincareDescriptors(t *testing.T) {
	db := open(t)
	start := time.Date(2026, 11, 8, 3, 0, 0, 0, utc)
	var recs []strapdb.Record
	for i := 0; i < 600; i++ { // alternating 1000 / 1040 ms beats, one beat a record: every adjacent difference is 40 ms
		rr := uint16(1000)
		if i%2 == 1 {
			rr = 1040
		}
		recs = append(recs, strapdb.Record{Number: uint32(1 + i), Body: fullRecord(uint32(1+i), start.Add(time.Duration(i)*time.Second), 60, 0.01, 335, 2, rr)})
	}
	if err := db.PutRecords(recs); err != nil {
		t.Fatal(err)
	}
	b, err := ReadBeats(db, start, start.Add(time.Hour), 100)
	if err != nil {
		t.Fatal(err)
	}
	if b.Pairs != 599 {
		t.Errorf("%d pairs, want 599 (600 beats in one unbroken run)", b.Pairs)
	}
	if len(b.A) > 100 || len(b.A) != len(b.B) || len(b.A) < 90 {
		t.Errorf("%d points drawn for a limit of 100", len(b.A))
	}
	if math.Abs(b.RMSSD-40) > 0.2 || math.Abs(b.SD1-40/math.Sqrt2) > 0.5 {
		t.Errorf("RMSSD %.1f SD1 %.1f, want 40 and 28.3", b.RMSSD, b.SD1)
	}
	if math.Abs(b.MeanRR-1020) > 1 {
		t.Errorf("mean RR %.1f, want about 1020", b.MeanRR)
	}
}
