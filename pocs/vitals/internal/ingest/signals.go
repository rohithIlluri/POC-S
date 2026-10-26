package ingest

import (
	"errors"
	"math"
	"sort"
	"time"

	"github.com/rohithIlluri/POC-S/pocs/vitals/internal/hrv"
	"github.com/rohithIlluri/POC-S/pocs/vitals/internal/strapdb"
	"github.com/rohithIlluri/POC-S/pocs/vitals/internal/whoopble"
)

// Signals is a window of the strap's recording, rolled up into fixed steps for drawing. Every array has
// one entry per step that holds at least one record, so a gap in T is time the strap recorded nothing
// (off the wrist, flat battery, or not yet synced). Values are means over the step unless named otherwise;
// a 0 in HR or Temp means the step had no valid reading of that kind.
type Signals struct {
	From  int64     `json:"from"` // unix ms, inclusive
	To    int64     `json:"to"`   // unix ms, exclusive
	Step  int       `json:"step"` // seconds
	T     []int64   `json:"t"`    // start of each step, unix ms
	HR    []float64 `json:"hr"`
	HRMin []float64 `json:"hr_min"`
	HRMax []float64 `json:"hr_max"`
	Move  []float64 `json:"move"`     // mean movement (the strap's own unit; above 0.03 counts as moving)
	MoveX []float64 `json:"move_max"` // largest movement in the step
	Temp  []float64 `json:"temp"`     // skin temperature, degrees C (likely; confirmed to track wear and cooling)
	State []int     `json:"state"`    // the strap's own state: 0 awake, 1 still, 2 sleep, 3 up (a motion-only rule)
	RR    []int     `json:"rr"`       // beat-to-beat intervals the strap delivered in the step
	N     []int     `json:"n"`        // records in the step (about one a second when worn)
}

// MaxSignalSteps caps how many steps one call may return.
const MaxSignalSteps = 20000

// ReadSignals rolls the heart records stamped in [from, to) up into step-second buckets.
func ReadSignals(db *strapdb.DB, from, to time.Time, step time.Duration) (Signals, error) {
	out := Signals{From: from.UnixMilli(), To: to.UnixMilli(), Step: int(step / time.Second)}
	if step < time.Second || !to.After(from) {
		return out, errors.New("give a window with from before to and a step of at least 1 second")
	}
	if int(to.Sub(from)/step) > MaxSignalSteps {
		return out, errors.New("too many steps in that window: use a larger step")
	}
	type acc struct {
		hrSum, hrMin, hrMax float64
		hrN                 int
		moveSum, moveMax    float64
		tempSum             float64
		tempN, n, rr        int
		states              [4]int
	}
	buckets := map[int64]*acc{}
	err := db.RecordsInTime(from, to, func(r strapdb.Record) bool {
		h, ok := whoopble.DecodeHistoryFull(r.Body)
		if !ok {
			return true
		}
		k := h.Time.UnixMilli() / step.Milliseconds() * step.Milliseconds()
		a := buckets[k]
		if a == nil {
			a = &acc{hrMin: math.MaxFloat64}
			buckets[k] = a
		}
		a.n++
		if h.HR >= 30 && h.HR <= 220 {
			v := float64(h.HR)
			a.hrSum += v
			a.hrN++
			a.hrMin = math.Min(a.hrMin, v)
			a.hrMax = math.Max(a.hrMax, v)
		}
		mv := float64(h.Movement)
		if !math.IsNaN(mv) && !math.IsInf(mv, 0) && mv >= 0 {
			a.moveSum += mv
			a.moveMax = math.Max(a.moveMax, mv)
		}
		if x, ok := whoopble.DecodeHistoryExtras(r.Body); ok && x.Kind != whoopble.KindWarm && x.SkinTempC >= 15 && x.SkinTempC <= 45 {
			a.tempSum += x.SkinTempC
			a.tempN++
		}
		if int(h.Sleep) < len(a.states) {
			a.states[h.Sleep]++
		}
		a.rr += len(h.RR)
		return true
	})
	if err != nil {
		return out, err
	}
	keys := make([]int64, 0, len(buckets))
	for k := range buckets {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool { return keys[i] < keys[j] })
	round := func(v float64, places float64) float64 { p := math.Pow(10, places); return math.Round(v*p) / p }
	for _, k := range keys {
		a := buckets[k]
		out.T = append(out.T, k)
		out.N = append(out.N, a.n)
		out.RR = append(out.RR, a.rr)
		if a.hrN > 0 {
			out.HR = append(out.HR, round(a.hrSum/float64(a.hrN), 1))
			out.HRMin = append(out.HRMin, a.hrMin)
			out.HRMax = append(out.HRMax, a.hrMax)
		} else {
			out.HR, out.HRMin, out.HRMax = append(out.HR, 0), append(out.HRMin, 0), append(out.HRMax, 0)
		}
		out.Move = append(out.Move, round(a.moveSum/float64(a.n), 3))
		out.MoveX = append(out.MoveX, round(a.moveMax, 3))
		if a.tempN > 0 {
			out.Temp = append(out.Temp, round(a.tempSum/float64(a.tempN), 1))
		} else {
			out.Temp = append(out.Temp, 0)
		}
		best := 0
		for s := range a.states {
			if a.states[s] > a.states[best] {
				best = s
			}
		}
		out.State = append(out.State, best)
	}
	return out, nil
}

// Beats is the beat-to-beat view of a window: adjacent normal beat pairs for a Poincare plot, with the
// standard descriptors (Brennan et al. 2001: SD1 is RMSSD over the square root of 2; SD2 follows from the
// variance of the intervals and of their successive differences).
type Beats struct {
	From   int64     `json:"from"`
	To     int64     `json:"to"`
	Pairs  int       `json:"pairs"` // adjacent normal pairs found in the whole window
	A      []float64 `json:"a"`     // RR(i), a thinned sample of the pairs, for drawing
	B      []float64 `json:"b"`     // RR(i+1)
	RMSSD  float64   `json:"rmssd"`
	SD1    float64   `json:"sd1"`
	SD2    float64   `json:"sd2"`
	MeanRR float64   `json:"mean_rr"`
}

// ReadBeats collects the adjacent beat pairs in [from, to) and thins them to at most max points.
func ReadBeats(db *strapdb.DB, from, to time.Time, max int) (Beats, error) {
	out := Beats{From: from.UnixMilli(), To: to.UnixMilli()}
	if !to.After(from) {
		return out, errors.New("from must be before to")
	}
	if max < 50 {
		max = 50
	}
	var recs []whoopbleRR
	err := db.RecordsInTime(from, to, func(r strapdb.Record) bool {
		if h, ok := whoopble.DecodeHistoryFull(r.Body); ok {
			rr := make([]float64, len(h.RR))
			for i, v := range h.RR {
				rr[i] = float64(v)
			}
			recs = append(recs, whoopbleRR{h.Time, rr})
		}
		return true
	})
	if err != nil {
		return out, err
	}
	sort.Slice(recs, func(i, j int) bool { return recs[i].t.Before(recs[j].t) })
	// runs of consecutive beats: a gap over 3 s or a record without RR ends a run (the same rule as the HRV code)
	var runs [][]float64
	var cur []float64
	var prev time.Time
	for _, r := range recs {
		if len(r.rr) == 0 || (!prev.IsZero() && r.t.Sub(prev) > 3*time.Second) {
			if len(cur) > 0 {
				runs = append(runs, cur)
				cur = nil
			}
		}
		cur = append(cur, r.rr...)
		prev = r.t
	}
	if len(cur) > 0 {
		runs = append(runs, cur)
	}
	var all [][2]float64
	for _, run := range runs {
		all = append(all, hrv.AdjacentPairs(run)...)
	}
	out.Pairs = len(all)
	if len(all) == 0 {
		return out, nil
	}
	var sumRR, sumD2, sumD float64
	for _, p := range all {
		d := p[1] - p[0]
		sumRR += p[0]
		sumD += d
		sumD2 += d * d
	}
	n := float64(len(all))
	out.MeanRR = math.Round(sumRR/n*10) / 10
	out.RMSSD = math.Round(math.Sqrt(sumD2/n)*10) / 10
	meanD := sumD / n
	varD := sumD2/n - meanD*meanD // variance of the successive differences
	var varRR float64
	meanRR := sumRR / n
	for _, p := range all {
		varRR += (p[0] - meanRR) * (p[0] - meanRR)
	}
	varRR /= n
	out.SD1 = math.Round(math.Sqrt(0.5*varD)*10) / 10
	if sd2 := 2*varRR - 0.5*varD; sd2 > 0 {
		out.SD2 = math.Round(math.Sqrt(sd2)*10) / 10
	}
	stride := (len(all) + max - 1) / max
	for i := 0; i < len(all); i += stride {
		out.A = append(out.A, all[i][0])
		out.B = append(out.B, all[i][1])
	}
	return out, nil
}

type whoopbleRR struct {
	t  time.Time
	rr []float64
}
