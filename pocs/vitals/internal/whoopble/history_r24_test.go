package whoopble

import (
	"encoding/binary"
	"math"
	"testing"
	"time"
)

func TestDecodeHistoryExtras(t *testing.T) {
	b := bodyV24(2956521, 1792635141, 16384, 62, [3]float32{}, 0.008, 2, 0, 968)
	binary.LittleEndian.PutUint16(b[15:], 330) // board 33 C (whole degrees)
	b[28] = 0                                  // quality 0
	b[31] = 255
	binary.LittleEndian.PutUint16(b[72:], 345) // skin 34.5 C
	b[79] = 7                                  // inside an SpO2 window
	b[82] = 96
	binary.LittleEndian.PutUint16(b[88:], 5542)
	x, ok := DecodeHistoryExtras(b)
	if !ok {
		t.Fatal("not decoded")
	}
	if x.Steps != 5542 || x.SkinTempC != 34.5 || x.BoardTempC != 33 || x.Quality != 0 || !x.RROK() || x.QualityByte != 255 {
		t.Errorf("extras %+v", x)
	}
	if v, ok := x.SpO2(); !ok || v != 96 {
		t.Errorf("SpO2 %d %v", v, ok)
	}
	b[82] = 160 // a status code, not a percentage
	if x, _ := DecodeHistoryExtras(b); func() bool { _, ok := x.SpO2(); return ok }() {
		t.Error("a status code is not an SpO2 value")
	}
	b[82], b[79] = 96, 12 // outside a window
	if x, _ := DecodeHistoryExtras(b); x.SpO2Window {
		t.Error("byte 79 = 12 is outside an SpO2 window")
	}
	b[28] = 0x61 // bits 5-6 = 3, bit 0 = movement flicker
	if x, _ := DecodeHistoryExtras(b); x.Quality != 3 || x.RROK() {
		t.Errorf("quality %d", x.Quality)
	}
	b[1], b[2] = 25, 0
	if _, ok := DecodeHistoryExtras(b); ok {
		t.Error("a pulse record has no heart-record extras")
	}
}

func TestStepsBetweenWraps(t *testing.T) {
	if StepsBetween(2637, 13384) != 10747 {
		t.Error("plain difference")
	}
	if StepsBetween(65530, 4) != 10 {
		t.Error("the 16-bit counter wraps")
	}
}

func TestStrapMoving(t *testing.T) {
	if StrapMoving(0.008) || !StrapMoving(0.031) {
		t.Error("threshold 0.03")
	}
}

func TestPulseBurst(t *testing.T) {
	b := make([]byte, 76)
	b[0], b[1], b[2] = TypeHistory, 25, 0
	binary.LittleEndian.PutUint16(b[13:], 17)
	binary.LittleEndian.PutUint32(b[67:], math.Float32bits(0.13210112))
	n, mv, ok := PulseBurst(b)
	if !ok || n != 17 || mv != 0.13210112 {
		t.Errorf("burst %d movement %v ok %v", n, mv, ok)
	}
	b[1] = 24
	if _, _, ok := PulseBurst(b); ok {
		t.Error("a heart record is not a pulse record")
	}
}

func eventBody(number uint16, sec uint32, payload []byte) []byte {
	b := make([]byte, eventPayloadOffset+len(payload))
	b[0] = TypeEvent
	binary.LittleEndian.PutUint16(b[2:], number)
	binary.LittleEndian.PutUint32(b[4:], sec)
	binary.LittleEndian.PutUint16(b[eventPayloadLenOffset:], uint16(len(payload)))
	copy(b[eventPayloadOffset:], payload)
	return b
}

func TestBatteryTimeToEmpty(t *testing.T) {
	// The real 22:23 report: SOC 44.5 %, 1 day 23 h 44 min left.
	p := []byte{2, 0xbd, 0x01, 0, 0, 0x05, 0x0f, 0, 0, 0, 0, 44, 23, 1, 0, 0x18, 0x01, 0, 0, 0}
	got, ok := BatteryTimeToEmpty(eventBody(EventBattery, 1792640580, p))
	if !ok || got != 47*time.Hour+44*time.Minute {
		t.Errorf("time to empty %v %v", got, ok)
	}
	p[11] = 60
	if _, ok := BatteryTimeToEmpty(eventBody(EventBattery, 1792640580, p)); ok {
		t.Error("60 minutes is not a valid minutes byte")
	}
	if _, ok := BatteryTimeToEmpty(eventBody(EventExtendedBattery, 1792640580, p)); ok {
		t.Error("only BATTERY_LEVEL is read here")
	}
}

func TestDecodeConditionReport(t *testing.T) {
	p := []byte{0x42, 0, 0, 0, 3, 0, 0xd6, 0x01, 0x0b, 0, 1, 0}
	c, ok := DecodeConditionReport(eventBody(EventConditionReport, 1792634390, p))
	if !ok || c.PendingUnits != 66 || c.PendingBursts != 3 || c.Percent != 47 || c.Time.Unix() != 1792634390 {
		t.Errorf("report %+v %v", c, ok)
	}
}

func TestDecodeWearDetectStats(t *testing.T) {
	// Laid out like the 23:14 event whose console line printed num_rec = 60,
	// orient_30 = 5, orient_60 = 10, lm_w_cnt = 25, state_cnt = 7200,
	// range_stab = 0.015292.
	p := make([]byte, 32)
	p[0], p[1], p[6], p[7], p[8], p[9], p[13] = 2, 2, 1, 60, 5, 10, 25
	binary.LittleEndian.PutUint16(p[22:], 7200)
	binary.LittleEndian.PutUint32(p[28:], math.Float32bits(0.015292))
	w, ok := DecodeWearDetectStats(eventBody(EventCaptouchThreshold, 1792642481, p))
	if !ok || w.NumRec != 60 || w.Orient30 != 5 || w.Orient60 != 10 || w.LmWCnt != 25 || w.StateCnt != 7200 || w.RangeStab != 0.015292 {
		t.Errorf("stats %+v %v", w, ok)
	}
}

func TestDecodeStrapError(t *testing.T) {
	p := []byte{1, 0, 0x23, 0x02, 9, 0, 0, 0, 0xf6, 0xea, 0x7a, 0x02}
	e, ok := DecodeStrapError(eventBody(EventError, 1792662900, p))
	if !ok || e.Code != 0x0223 || e.Sub != 9 || e.UptimeMs != 41609974 {
		t.Errorf("error %+v %v", e, ok)
	}
}

func TestParseSleepFlag(t *testing.T) {
	d, ok := ParseSleepFlag("10, 22824592: SLEEPFLAG: moving from state 'STILL' to 'SLEEP', cnt = 21, motion_long = 0.017778, pos_changed_long = 1")
	if !ok || d.From != "STILL" || d.To != "SLEEP" || d.Cnt != 21 || d.Window != "long" || d.Motion != 0.017778 || d.PosChanged != 1 {
		t.Errorf("detail %+v %v", d, ok)
	}
	// 0.017778 of the long window is 16 moving records out of 900.
	if math.Round(d.Motion*StrapMotionLongWindow) != 16 {
		t.Error("long window size")
	}
	if _, ok := ParseSleepFlag("SUPERVISOR: SOC report: 46.21"); ok {
		t.Error("not a SLEEPFLAG line")
	}
}
