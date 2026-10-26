package ingest

import (
	"encoding/binary"
	"fmt"
	"math"
	"testing"
	"time"

	"github.com/rohithIlluri/POC-S/pocs/vitals/internal/strapdb"
	"github.com/rohithIlluri/POC-S/pocs/vitals/internal/whoopble"
)

// consolePacket builds a console-log body the way the strap sends it: a
// 13-byte header with the packet time at [4:8), then the text.
func consolePacket(at time.Time, text string) []byte {
	b := make([]byte, 13, 13+len(text))
	b[0] = whoopble.TypeConsoleLog
	binary.LittleEndian.PutUint32(b[4:], uint32(at.Unix()))
	return append(b, text...)
}

func storeSOC(t *testing.T, db *strapdb.DB, start time.Time, every time.Duration, levels ...float64) {
	t.Helper()
	var bodies [][]byte
	for i, soc := range levels {
		at := start.Add(time.Duration(i) * every)
		bodies = append(bodies, consolePacket(at, fmt.Sprintf("10, %d: SUPERVISOR: SOC report: %.2f\n", 1000+i, soc)))
		bodies = append(bodies, consolePacket(at, "10, 1: BLE: History burst success.\n")) // unrelated line
	}
	if err := db.SaveBurst(nil, nil, bodies, strapdb.SyncState{}); err != nil {
		t.Fatal(err)
	}
}

func TestBatteryDrainAndHoursLeft(t *testing.T) {
	db := open(t)
	start := time.Date(2026, 10, 21, 22, 0, 0, 0, utc)
	// 1.2 percentage points an hour, one reading every 30 minutes for 9 hours.
	var levels []float64
	for i := 0; i < 19; i++ {
		levels = append(levels, 45-0.6*float64(i))
	}
	storeSOC(t, db, start, 30*time.Minute, levels...)
	b, err := ReadBattery(db)
	if err != nil {
		t.Fatal(err)
	}
	if !b.Have || b.Points != 19 || math.Abs(b.SOC-34.2) > 0.01 {
		t.Fatalf("battery %+v", b)
	}
	if !b.At.Equal(start.Add(9 * time.Hour)) {
		t.Errorf("At = %v, want the newest reading", b.At)
	}
	if math.Abs(b.PerHour-1.2) > 0.02 || math.Abs(b.HoursLeft-34.2/1.2) > 0.6 {
		t.Errorf("drain %.3f/h, %.1f h left; want 1.2/h, about 28.5 h", b.PerHour, b.HoursLeft)
	}
	if b.Charging {
		t.Error("a falling level is not charging")
	}
}

func TestBatteryWithoutEnoughHistoryGivesALevelButNoPrediction(t *testing.T) {
	db := open(t)
	storeSOC(t, db, time.Date(2026, 10, 21, 22, 0, 0, 0, utc), 10*time.Minute, 40, 39.9) // 10 minutes of data
	b, _ := ReadBattery(db)
	if !b.Have || b.SOC != 39.9 || b.HoursLeft != 0 || b.PerHour != 0 {
		t.Errorf("battery %+v: want the level only", b)
	}
}

func TestBatteryRisingMeansCharging(t *testing.T) {
	db := open(t)
	storeSOC(t, db, time.Date(2026, 10, 21, 22, 0, 0, 0, utc), 20*time.Minute, 30, 33, 36, 39, 42, 45, 48)
	b, _ := ReadBattery(db)
	if !b.Charging || b.HoursLeft != 0 {
		t.Errorf("battery %+v: want charging and no hours-left", b)
	}
}

func TestBatteryUnknownWhenNoConsoleWasEverStored(t *testing.T) {
	b, err := ReadBattery(open(t))
	if err != nil || b.Have || b.Points != 0 || b.Note == "" {
		t.Errorf("battery %+v, err %v", b, err)
	}
}

func TestBatterySeriesIsOrderedThinnedAndEndsOnTheLatestReading(t *testing.T) {
	db := open(t)
	var levels []float64
	for i := 0; i < 400; i++ { // a reading every 5 minutes, falling slowly
		levels = append(levels, 80-float64(i)*0.05)
	}
	storeSOC(t, db, time.Date(2026, 10, 21, 0, 0, 0, 0, utc), 5*time.Minute, levels...)
	b, err := ReadBattery(db)
	if err != nil {
		t.Fatal(err)
	}
	if len(b.Series) == 0 || len(b.Series) > MaxBatterySeries+1 {
		t.Fatalf("series has %d points, want 1 to %d", len(b.Series), MaxBatterySeries+1)
	}
	for i := 1; i < len(b.Series); i++ {
		if b.Series[i].T <= b.Series[i-1].T {
			t.Fatalf("series is not in time order at %d", i)
		}
	}
	if last := b.Series[len(b.Series)-1]; last.T != b.At.UnixMilli() || last.SOC != b.SOC {
		t.Errorf("series ends at %+v, want the latest reading %v at %v", last, b.SOC, b.At)
	}
}

func TestBatteryIgnoresDamagedReadings(t *testing.T) {
	db := open(t)
	start := time.Date(2026, 10, 21, 22, 0, 0, 0, utc)
	// A steady fall with one reading cut short to "2" by a packet boundary, and one stray 99.
	levels := []float64{30, 29.8, 29.6, 2, 29.2, 29.0, 99, 28.6, 28.4, 28.2, 28.0, 27.8}
	storeSOC(t, db, start, 30*time.Minute, levels...)
	b, err := ReadBattery(db)
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range b.Series {
		if p.SOC < 20 || p.SOC > 40 {
			t.Errorf("a damaged reading reached the series: %+v", p)
		}
	}
	if b.PerHour < 0.2 || b.PerHour > 0.6 {
		t.Errorf("drain %.2f/h, want about 0.4 once the damaged readings are ignored", b.PerHour)
	}
}

func TestBatteryChargingStepIsNotMistakenForADamagedReading(t *testing.T) {
	db := open(t)
	storeSOC(t, db, time.Date(2026, 10, 21, 22, 0, 0, 0, utc), 30*time.Minute, 20, 19.5, 19, 18.5, 60, 61, 62, 63)
	b, _ := ReadBattery(db)
	if b.SOC < 62 {
		t.Errorf("the level after charging was dropped: %v", b.SOC)
	}
}

// The band drains about a fifth as fast off the wrist. A rate taken over the last few hours alone, when most of them
// were off the wrist, promised 39 hours at 18% when wearing it lasts about 16.
func TestHoursLeftIsNotFlatteredByAStretchOffTheWrist(t *testing.T) {
	db := open(t)
	start := time.Date(2026, 10, 24, 0, 0, 0, 0, utc)
	var levels []float64
	soc := 60.0
	for i := 0; i < 48; i++ { // a reading every half hour for a day
		levels = append(levels, soc)
		worn := i < 28 || i > 44 // off the wrist from hour 14 to hour 22
		if worn {
			soc -= 0.55 // about 1.1 points an hour
		} else {
			soc -= 0.1
		}
	}
	storeSOC(t, db, start, 30*time.Minute, levels...)
	b, err := ReadBattery(db)
	if err != nil {
		t.Fatal(err)
	}
	// the last six hours were mostly worn here, so the short rate alone is not what this test is about; add an idle tail
	if b.HoursLeft <= 0 {
		t.Fatalf("battery %+v", b)
	}
	if want := b.SOC / 0.9; b.HoursLeft > want*1.05 { // never promise more than the day's real wearing rate allows
		t.Errorf("%.1f h left at %.1f%% (%.2f/h): more than the %.1f h that a rate of at least 0.9 an hour allows", b.HoursLeft, b.SOC, b.PerHour, want)
	}
}
