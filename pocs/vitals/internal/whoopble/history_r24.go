package whoopble

import (
	"encoding/binary"
	"math"
	"regexp"
	"strconv"
	"time"
)

// More of the strap's own record and event layouts, read off the user's strap
// and checked against a recorded night and morning (findings file, Round 12).
// Nothing here is copied from WHOOP code: the official app does not decode
// these bytes at all (it stores version-24 records as opaque "processed
// results" and uploads them), so every field below is an empirical fact with
// the evidence named next to it. Offsets are into the body (CRC removed).

// Strap sleep-state machine timing, inferred from the record stream and the
// strap's SLEEPFLAG console lines (every logged transition and every logged
// motion fraction is reproduced exactly by these numbers on the recorded night).
const (
	// StrapEpochRecords: the machine only changes state on a 30-record epoch
	// boundary (about 28.8 s); its "cnt" is the number of whole epochs spent in
	// the state it leaves.
	StrapEpochRecords = 30
	// StrapMotionThreshold: a record counts as "moving" when its movement float
	// (body[32:36]) is above this.
	StrapMotionThreshold = 0.03
	// StrapMotionShortWindow and StrapMotionLongWindow are the record windows of
	// the logged motion_short and motion_long fractions (about 2.4 and 14.4 min).
	StrapMotionShortWindow = 150
	StrapMotionLongWindow  = 900
	// SpO2WindowRecords and SpO2PeriodRecords: during SLEEP the strap runs an
	// on-board SpO2 measurement for 30 records every 1201 records (19.2 min).
	SpO2WindowRecords = 30
	SpO2PeriodRecords = 1201
)

// HistoryExtras are the further fields of a version-24 / kind-5 heart record.
type HistoryExtras struct {
	// Kind is body[2]: 5, or KindWarm (7), where SkinTempC is not skin temperature.
	Kind byte
	// Steps is a cumulative counter (u16 at [88:90]); it never decreases except
	// by wrapping at 65536. It climbs at 1.6-1.75 per second (98 per minute) in
	// sustained walking and credits 11-13 at once when a walking bout is
	// confirmed, like a pedometer's start-up filter. LIKELY steps; a counted walk
	// would confirm the scale. Use StepsBetween for differences.
	Steps uint16
	// SkinTempC is u16 at [72:74] in tenths of a degree: 27-36 C, warmest asleep,
	// coolest walking outdoors, 0.1 C steps. LIKELY the skin sensor (the strap
	// boots a MAX30208); not yet checked against an off-wrist period.
	SkinTempC float64
	// BoardTempC is u16 at [15:17] in tenths of a degree but only ever moves in
	// whole degrees (a 1 C sensor, matching the TMP103 the strap boots). It
	// tracks SkinTempC (r 0.98) about 1-2 C lower. LIKELY.
	BoardTempC float64
	// Quality is the 2-bit field at bits 5-6 of [28] (0 best, 3 worst). It gates
	// RR: with 0 the record carries RR 82 % of the time and the RR agrees with
	// the heart rate (1.9 % off by more than 20 %); with 3, 5 % and 36 %. It adds
	// information beyond movement. CONFIRMED as an RR-reliability indicator;
	// its exact definition is the strap's own.
	Quality uint8
	// QualityByte is [31]: 255 in 51 % of records (RR present 81 %), otherwise
	// mostly 198-213 (RR present 12 %). Meaning not established.
	QualityByte uint8
	// SpO2Window marks the 30-record windows of the on-board SpO2 measurement
	// (the low nibble of [79] is 7 only inside them and 12 elsewhere; the
	// first one ended 2 s before the console line "SIGPROC: generated a valid
	// SPO2 during sleep").
	SpO2Window bool
	// SpO2Raw is [82]: 0 outside the windows; inside, either an oxygen
	// saturation in percent or a status code (multiples of 8 such as 8, 16, 32,
	// 128, 160). Use SpO2 to get only the plausible percentages.
	SpO2Raw uint8
	// Activity is [85] (0-127): 0 whenever the strap is in STILL, SLEEP or UP;
	// nonzero values in WAKE track movement and heart rate. Meaning not
	// established.
	Activity uint8
}

// SpO2 returns the record's on-board oxygen saturation in percent when it is
// inside an SpO2 window and the byte holds a plausible percentage (70-100).
// On the recorded night 52 % of window records did; median 96 %, p10 90 %.
func (h HistoryExtras) SpO2() (int, bool) {
	if !h.SpO2Window || h.SpO2Raw < 70 || h.SpO2Raw > 100 {
		return 0, false
	}
	return int(h.SpO2Raw), true
}

// RROK reports whether the record's RR values come with the strap's best
// quality level. Filtering RR with it removes most implausible beats.
func (h HistoryExtras) RROK() bool { return h.Quality == 0 }

// DecodeHistoryExtras reads the further fields of a version-24 / kind-5 or kind-7 record.
// In kind 7 SkinTempC is not skin temperature (it read about 40 C); check Kind.
func DecodeHistoryExtras(body []byte) (HistoryExtras, bool) {
	if len(body) < 90 || body[0] != TypeHistory || body[1] != 24 || (body[2] != 5 && body[2] != KindWarm) {
		return HistoryExtras{}, false
	}
	return HistoryExtras{
		Kind:        body[2],
		Steps:       binary.LittleEndian.Uint16(body[88:90]),
		SkinTempC:   float64(binary.LittleEndian.Uint16(body[72:74])) / 10,
		BoardTempC:  float64(binary.LittleEndian.Uint16(body[15:17])) / 10,
		Quality:     (body[28] >> 5) & 3,
		QualityByte: body[31],
		SpO2Window:  body[79]&0x0f == 7,
		SpO2Raw:     body[82],
		Activity:    body[85],
	}, true
}

// StepsBetween is how far the step counter moved from a to b, allowing for one
// wrap of the 16-bit counter.
func StepsBetween(a, b uint16) int { return int(b - a) }

// StrapMoving reports whether a movement value counts as motion for the
// strap's own sleep-state machine.
func StrapMoving(movement float32) bool { return movement > StrapMotionThreshold }

// PulseBurst is the u16 at [13:15] of a version-25 / kind-0 record: the burst
// sequence number (every record of one 40-record burst has the same value, and
// it rises by one per burst). PulseMovement, the float32 at [67:71], is bit for
// bit the movement value of the heart record with the same timestamp.
func PulseBurst(body []byte) (burst uint16, movement float32, ok bool) {
	if len(body) < 71 || body[0] != TypeHistory || body[1] != 25 || body[2] != 0 {
		return 0, 0, false
	}
	return binary.LittleEndian.Uint16(body[13:15]),
		math.Float32frombits(binary.LittleEndian.Uint32(body[67:71])), true
}

// Event numbers decoded below.
const (
	EventError              = 1
	EventConditionReport    = 29 // STRAP_CONDITION_REPORT
	EventCaptouchThreshold  = 32 // CAPTOUCH_AUTOTHRESHOLD_ACTION
	EventExtendedBattery    = 63
	eventPayloadOffset      = 12
	eventPayloadLenOffset   = 10
	batteryTimeToEmptyIndex = 11
)

func eventPayload(body []byte, number uint16, min int) ([]byte, bool) {
	if len(body) < eventPayloadOffset+min || body[0] != TypeEvent ||
		binary.LittleEndian.Uint16(body[2:4]) != number {
		return nil, false
	}
	return body[eventPayloadOffset:], true
}

// BatteryTimeToEmpty reads the strap's own runtime estimate from a
// BATTERY_LEVEL event: payload [11] minutes, [12] hours, [13] days. It counted
// down 14 h 58 min over 14 h 04 min of wall time on the recorded night and
// rolled from 2 d 0 h 0 min to 1 d 23 h 44 min. EXTENDED_BATTERY_INFORMATION
// repeats the same three bytes at payload [15:18]. CONFIRMED (shape and rate).
func BatteryTimeToEmpty(body []byte) (time.Duration, bool) {
	p, ok := eventPayload(body, EventBattery, 14)
	if !ok {
		return 0, false
	}
	i := batteryTimeToEmptyIndex
	m, h, d := time.Duration(p[i]), time.Duration(p[i+1]), time.Duration(p[i+2])
	if m > 59 || h > 23 {
		return 0, false
	}
	return d*24*time.Hour + h*time.Hour + m*time.Minute, true
}

// ConditionReport is event 29, sent about every ten minutes.
type ConditionReport struct {
	Time time.Time
	// PendingUnits (u32 at payload[0:4]) grows by about 63-67 per ten minutes
	// while no phone syncs and falls back after each sync: the same rate as the
	// flash "Trim" pointer (about 10 records per unit). LIKELY the unsynced
	// backlog in flash units.
	PendingUnits uint32
	// PendingBursts (u16 at [4:6]) rises by one about every 20 minutes since the
	// last sync (the cadence of the optical bursts) and resets on sync. LIKELY.
	PendingBursts uint16
	// Percent (u16 at [6:8], tenths) is the battery state of charge; it matches
	// BATTERY_LEVEL to 0.1 %. CONFIRMED.
	Percent float64
}

// DecodeConditionReport reads a STRAP_CONDITION_REPORT event.
func DecodeConditionReport(body []byte) (ConditionReport, bool) {
	p, ok := eventPayload(body, EventConditionReport, 8)
	if !ok {
		return ConditionReport{}, false
	}
	return ConditionReport{
		Time:          exactTime(body[4:8], body[8:10]),
		PendingUnits:  binary.LittleEndian.Uint32(p[0:4]),
		PendingBursts: binary.LittleEndian.Uint16(p[4:6]),
		Percent:       float64(binary.LittleEndian.Uint16(p[6:8])) / 10,
	}, true
}

// WearDetectStats is event 32, sent every 7200 records (about 1 h 55 min)
// right after the console line "SIGPROC-WEAR-DETECT V5: ..."; the fields below
// equal the numbers printed in that line (named as the strap names them) in
// every pair checked.
type WearDetectStats struct {
	NumRec    uint8   // payload[7]
	Orient30  uint8   // payload[8]
	Orient60  uint8   // payload[9]
	LmWCnt    uint8   // payload[13]
	StateCnt  uint16  // payload[22:24], 7200
	RangeStab float32 // payload[28:32], float32
}

// DecodeWearDetectStats reads a CAPTOUCH_AUTOTHRESHOLD_ACTION event.
func DecodeWearDetectStats(body []byte) (WearDetectStats, bool) {
	p, ok := eventPayload(body, EventCaptouchThreshold, 32)
	if !ok {
		return WearDetectStats{}, false
	}
	return WearDetectStats{
		NumRec:    p[7],
		Orient30:  p[8],
		Orient60:  p[9],
		LmWCnt:    p[13],
		StateCnt:  binary.LittleEndian.Uint16(p[22:24]),
		RangeStab: math.Float32frombits(binary.LittleEndian.Uint32(p[28:32])),
	}, true
}

// StrapError is event 1. Code (u16 at payload[2:4]) matched console errors in
// time: 0x0205 with "BLE SPI: wait for IRQ max retry reached", 0x0223 with
// "Analytics: Zero's detected in channel 5". UptimeMs (u32 at [8:12]) is the
// strap's uptime in ms: 1 ms after the matching console line's uptime in both
// 0x0223 events checked.
type StrapError struct {
	Code     uint16
	Sub      uint8 // payload[4]
	UptimeMs uint32
}

// DecodeStrapError reads an ERROR event.
func DecodeStrapError(body []byte) (StrapError, bool) {
	p, ok := eventPayload(body, EventError, 12)
	if !ok {
		return StrapError{}, false
	}
	return StrapError{
		Code:     binary.LittleEndian.Uint16(p[2:4]),
		Sub:      p[4],
		UptimeMs: binary.LittleEndian.Uint32(p[8:12]),
	}, true
}

// SleepFlagDetail is the numeric part of a SLEEPFLAG console line, e.g.
// "SLEEPFLAG: moving from state 'STILL' to 'SLEEP', cnt = 21, motion_long =
// 0.017778, pos_changed_long = 1". Window says which fraction was printed
// ("short" or "long"). Cnt is whole 30-record epochs spent in the old state.
type SleepFlagDetail struct {
	From, To   string
	Cnt        int
	Window     string
	Motion     float64 // fraction of moving records in the window
	PosChanged int
}

var sleepFlagDetailRE = regexp.MustCompile(`SLEEPFLAG: moving from state '([A-Z]+)' to '([A-Z]+)', cnt = (\d+), motion_(short|long) = ([0-9.]+), pos_changed_(?:short|long) = (\d+)`)

// ParseSleepFlag reads a SLEEPFLAG line with its numbers.
func ParseSleepFlag(line string) (SleepFlagDetail, bool) {
	m := sleepFlagDetailRE.FindStringSubmatch(line)
	if m == nil {
		return SleepFlagDetail{}, false
	}
	cnt, err1 := strconv.Atoi(m[3])
	mot, err2 := strconv.ParseFloat(m[5], 64)
	pos, err3 := strconv.Atoi(m[6])
	if err1 != nil || err2 != nil || err3 != nil {
		return SleepFlagDetail{}, false
	}
	return SleepFlagDetail{From: m[1], To: m[2], Cnt: cnt, Window: m[4], Motion: mot, PosChanged: pos}, true
}
