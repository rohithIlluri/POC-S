package science

import (
	"math"
	"time"
)

// HRPoint is one heart-rate reading.
type HRPoint struct {
	T  time.Time
	HR float64
}

// Interval is a heart rate held for some seconds.
type Interval struct {
	HR      float64
	Seconds float64
}

const (
	minPlausibleHR = 30
	maxPlausibleHR = 230
)

// Intervals turns readings (in time order) into held intervals. Each reading
// lasts until the next one, but never longer than maxGap, so a strap that
// went quiet doesn't count as an hour at the last heart rate. Implausible
// readings are dropped.
func Intervals(points []HRPoint, maxGap time.Duration) []Interval {
	var out []Interval
	for i, p := range points {
		if p.HR < minPlausibleHR || p.HR > maxPlausibleHR {
			continue
		}
		d := time.Second
		if i+1 < len(points) {
			d = points[i+1].T.Sub(p.T)
		}
		if d <= 0 {
			continue
		}
		if d > maxGap {
			d = maxGap
		}
		out = append(out, Interval{HR: p.HR, Seconds: d.Seconds()})
	}
	return out
}

// ZoneOf returns the heart-rate zone of hr as a share of max heart rate:
// 0 below 50%, then 1 (50-60%), 2 (60-70%), 3 (70-80%), 4 (80-90%), 5 (90%+).
// These are the same bands Edwards weights 1 to 5.
func ZoneOf(hr, hrMax float64) int {
	if hrMax <= 0 {
		return 0
	}
	switch x := hr / hrMax; {
	case x >= 0.9:
		return 5
	case x >= 0.8:
		return 4
	case x >= 0.7:
		return 3
	case x >= 0.6:
		return 2
	case x >= 0.5:
		return 1
	}
	return 0
}

// ZoneMinutes is the time spent in each zone (index as ZoneOf), in minutes.
func ZoneMinutes(iv []Interval, hrMax float64) [6]float64 {
	var z [6]float64
	for _, i := range iv {
		z[ZoneOf(i.HR, hrMax)] += i.Seconds / 60
	}
	return z
}

// EdwardsTRIMP is the zone-weighted training impulse (Edwards 1993): minutes
// spent at 50-60%, 60-70%, 70-80%, 80-90% and 90-100% of max heart rate,
// weighted 1 to 5, summed. Below 50% counts for nothing.
func EdwardsTRIMP(iv []Interval, hrMax float64) float64 {
	if hrMax <= 0 {
		return 0
	}
	var total float64
	for _, i := range iv {
		x := i.HR / hrMax
		w := 0.0
		switch {
		case x >= 0.9:
			w = 5
		case x >= 0.8:
			w = 4
		case x >= 0.7:
			w = 3
		case x >= 0.6:
			w = 2
		case x >= 0.5:
			w = 1
		}
		total += i.Seconds / 60 * w
	}
	return total
}

// BanisterTRIMP is the exponentially weighted training impulse: minutes ×
// x × a·e^(b·x) with x the fraction of heart-rate reserve, (HR − rest) /
// (max − rest). Men use a = 0.64, b = 1.92; women a = 0.86, b = 1.67.
//
// Status: the constants were found on several independent pages but not in
// the primary paper, and one worked example elsewhere disagreed with the
// formula, so treat the absolute value as approximate. Edwards is the
// primary load measure; this one is for cross-checking.
func BanisterTRIMP(iv []Interval, hrRest, hrMax float64, sex Sex) float64 {
	if hrMax <= hrRest {
		return 0
	}
	a, b := 0.64, 1.92
	if sex == Female {
		a, b = 0.86, 1.67
	}
	var total float64
	for _, i := range iv {
		x := clamp((i.HR-hrRest)/(hrMax-hrRest), 0, 1)
		total += i.Seconds / 60 * x * a * math.Exp(b*x)
	}
	return total
}

// ReserveFloor is where counting starts on the heart-rate-reserve scale: 40% of the way from resting to maximum heart
// rate, the lower edge of "moderate" intensity in the ACSM classification (Garber et al. 2011). Below it, a heart rate
// is the body going about an ordinary day, not training load.
//
// Why reserve and not a share of maximum heart rate. A share of maximum starts counting at 50% of it (94 bpm for a
// maximum of 188), a rate an ordinary seated, awake person often sits at for hours, so a day of desk work scored as
// a hard day (strain 18 of 21 with the wearer reporting an easy day). Heart-rate reserve measures from your own
// resting rate, so the same 94 bpm counts for a resting rate of 80 and not for 55.
const ReserveFloor = 0.40

// MinReserve is the smallest gap between resting and maximum heart rate that the reserve scale is used for; below it
// the scale is too coarse to mean anything, and the older share-of-maximum scale is used instead.
const MinReserve = 30.0

// PlausibleRest says whether rest can be a resting heart rate for this maximum: at most 60% of it (113 bpm for a maximum
// of 188). A day with only hard exercise recorded has a "lowest 5-minute average" that is not a resting rate, and
// measuring from it would erase the whole day.
func PlausibleRest(rest, hrMax float64) bool {
	return rest > 0 && rest <= 0.6*hrMax && hrMax-rest >= MinReserve
}

// ReserveShare is hr as a share of the heart-rate reserve: 0 at rest, 1 at maximum.
func ReserveShare(hr, rest, hrMax float64) float64 {
	if hrMax-rest < MinReserve {
		return 0
	}
	return (hr - rest) / (hrMax - rest)
}

// ZoneOfReserve is ZoneOf on the reserve scale: 0 below 40% of reserve, then 1 (40-50%), 2 (50-60%), 3 (60-70%),
// 4 (70-80%), 5 (80%+).
func ZoneOfReserve(hr, rest, hrMax float64) int {
	switch x := ReserveShare(hr, rest, hrMax); {
	case x >= ReserveFloor+0.4:
		return 5
	case x >= ReserveFloor+0.3:
		return 4
	case x >= ReserveFloor+0.2:
		return 3
	case x >= ReserveFloor+0.1:
		return 2
	case x >= ReserveFloor:
		return 1
	}
	return 0
}

// ZoneMinutesReserve is the time in each reserve zone (index as ZoneOfReserve), in minutes.
func ZoneMinutesReserve(iv []Interval, rest, hrMax float64) [6]float64 {
	var z [6]float64
	for _, i := range iv {
		z[ZoneOfReserve(i.HR, rest, hrMax)] += i.Seconds / 60
	}
	return z
}

// EdwardsTRIMPReserve is Edwards' zone-weighted impulse (weights 1 to 5) on the reserve zones.
func EdwardsTRIMPReserve(iv []Interval, rest, hrMax float64) float64 {
	var total float64
	for _, i := range iv {
		total += i.Seconds / 60 * float64(ZoneOfReserve(i.HR, rest, hrMax))
	}
	return total
}

// StrainTau sets the strain scale: strain = 21 × (1 − e^(−TRIMP/StrainTau)).
// This mapping is vitals' own design: it rises steeply for the first hour of
// real work, saturates toward 21, and needs no history. 200 puts an hour of
// steady work at 70-80% of max heart rate (Edwards load 180) near 12. Tune it
// against your own days.
const StrainTau = 200.0

// Strain maps an Edwards training impulse to a 0-21 day strain.
func Strain(trimp float64) float64 {
	if trimp <= 0 {
		return 0
	}
	return 21 * (1 - math.Exp(-trimp/StrainTau))
}
