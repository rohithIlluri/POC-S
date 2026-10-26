package ingest

import (
	"math"
	"sort"
	"time"

	"github.com/rohithIlluri/POC-S/pocs/vitals/internal/science"
	"github.com/rohithIlluri/POC-S/pocs/vitals/internal/strapdb"
	"github.com/rohithIlluri/POC-S/pocs/vitals/internal/whoopble"
)

// A heart rate can sit well above resting for reasons that are not exercise: nicotine, caffeine, stress, a hot room,
// a large meal, an infection. From the wrist these look the same: the heart is working and the arm is not. The band
// cannot say which cause it was, and cycling or lifting look the same too (the wrist stays still), so nothing is
// subtracted from strain. This finds the stretches, so they can be shown as what they are.

// StillMovement is the per-minute median movement below which the wrist counts as barely moving. The band's movement
// value sits at about 0.007 asleep and about 0.02 on calm daytime minutes, and at 0.06 and up while awake and moving
// about (docs/whoop-protocol-findings.md); 0.06 is the lower edge of "moving". It is not yet checked against a
// counted walk, so a slow walk may be called still.
const StillMovement = 0.06

// StillMinMinutes is how long a stretch must last to be reported: a few minutes of raised heart rate is a staircase.
const StillMinMinutes = 10

// StillEpisode is one stretch of raised heart rate with little movement.
type StillEpisode struct {
	StartMs int64   `json:"start_ms"`
	EndMs   int64   `json:"end_ms"`
	Minutes float64 `json:"minutes"`
	AvgHR   float64 `json:"avg_hr"`
	PeakHR  float64 `json:"peak_hr"`
	// MoveMedian is the median of the minutes' median movement, to be read against StillMovement.
	MoveMedian float64 `json:"move_median"`
}

type stillMinute struct {
	t       int64 // unix ms, start of the minute
	hr      float64
	moveMed float64
	hrN     int
	peak    float64
	hrSum   float64
	moves   []float64
}

// RaisedStill finds the stretches in [from, to) where heart rate was at or above the strain floor (see
// science.ReserveFloor) while the wrist barely moved. It also returns how much of the day's training load those
// minutes account for.
func RaisedStill(db *strapdb.DB, from, to time.Time, rest, hrMax float64) (eps []StillEpisode, load float64, err error) {
	if !science.PlausibleRest(rest, hrMax) {
		return []StillEpisode{}, 0, nil
	}
	eps = []StillEpisode{} // an empty list, not null, in the JSON
	byMin := map[int64]*stillMinute{}
	err = db.RecordsInTime(from, to, func(r strapdb.Record) bool {
		h, ok := whoopble.DecodeHistoryFull(r.Body)
		if !ok || h.HR < 30 || h.HR > 220 || h.Kind == whoopble.KindWarm { // charging records: the heart rate is real, the wear state is not known
			return true
		}
		k := h.Time.Unix() / 60 * 60
		m := byMin[k]
		if m == nil {
			m = &stillMinute{t: k * 1000}
			byMin[k] = m
		}
		m.hrN++
		m.hrSum += float64(h.HR)
		m.peak = math.Max(m.peak, float64(h.HR))
		if mv := float64(h.Movement); !math.IsNaN(mv) && !math.IsInf(mv, 0) && mv >= 0 {
			m.moves = append(m.moves, mv)
		}
		return true
	})
	if err != nil {
		return nil, 0, err
	}
	keys := make([]int64, 0, len(byMin))
	for k := range byMin {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool { return keys[i] < keys[j] })

	var cur []*stillMinute
	flush := func() {
		if float64(len(cur)) >= StillMinMinutes {
			ep := StillEpisode{StartMs: cur[0].t, EndMs: cur[len(cur)-1].t + 60000, Minutes: float64(len(cur))}
			var hrs, meds []float64
			for _, m := range cur {
				hrs = append(hrs, m.hr)
				meds = append(meds, m.moveMed)
				ep.PeakHR = math.Max(ep.PeakHR, m.peak)
				load += float64(science.ZoneOfReserve(m.hr, rest, hrMax))
			}
			ep.AvgHR = mean(hrs)
			ep.MoveMedian = median(meds)
			eps = append(eps, ep)
		}
		cur = nil
	}
	for _, k := range keys {
		m := byMin[k]
		if m.hrN < 30 || len(m.moves) < 30 { // under half a minute of data: no judgement
			continue
		}
		m.hr = m.hrSum / float64(m.hrN)
		m.moveMed = median(m.moves)
		qualifies := science.ZoneOfReserve(m.hr, rest, hrMax) >= 1 && m.moveMed < StillMovement
		if qualifies && len(cur) > 0 && m.t-cur[len(cur)-1].t > 3*60000 {
			flush() // a gap of more than 3 minutes ends the stretch
		}
		if qualifies {
			cur = append(cur, m)
		} else if len(cur) > 0 && m.t-cur[len(cur)-1].t > 3*60000 {
			flush()
		}
	}
	flush()
	return eps, load, nil
}

func mean(v []float64) float64 {
	var s float64
	for _, x := range v {
		s += x
	}
	return s / float64(len(v))
}

func median(v []float64) float64 {
	if len(v) == 0 {
		return 0
	}
	c := append([]float64(nil), v...)
	sort.Float64s(c)
	if len(c)%2 == 1 {
		return c[len(c)/2]
	}
	return (c[len(c)/2-1] + c[len(c)/2]) / 2
}
