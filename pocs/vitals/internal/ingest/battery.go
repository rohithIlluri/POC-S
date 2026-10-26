package ingest

import (
	"math"
	"sort"
	"time"

	"github.com/rohithIlluri/POC-S/pocs/vitals/internal/strapdb"
	"github.com/rohithIlluri/POC-S/pocs/vitals/internal/whoopble"
)

// Battery is the strap's own state-of-charge reading, taken from the "SOC
// report" lines in the firmware console it sends with every history download
// (about one per ten minutes). It is as fresh as the last sync, not live.
type Battery struct {
	Have      bool      `json:"have"`
	SOC       float64   `json:"soc,omitempty"`            // percent at At
	At        time.Time `json:"at,omitempty"`             // when the strap logged it
	Points    int       `json:"points"`                   // readings found
	PerHour   float64   `json:"drain_per_hour,omitempty"` // percentage points per hour, over the last few hours
	HoursLeft float64   `json:"hours_left,omitempty"`     // from At, at that rate; an estimate
	Charging  bool      `json:"charging,omitempty"`       // the level was rising
	// Series is the level over the last two days, oldest first, thinned to at most MaxBatterySeries points.
	Series []BatteryPoint `json:"series,omitempty"`
	Note   string         `json:"note"`
}

// BatteryPoint is one logged reading.
type BatteryPoint struct {
	T   int64   `json:"t"`   // unix ms
	SOC float64 `json:"soc"` // percent
}

// MaxBatterySeries caps the length of Battery.Series.
const MaxBatterySeries = 160

const batteryTailPackets = 12000

const (
	batteryWindow  = 6 * time.Hour // how far back the drain rate looks
	batteryMinSpan = time.Hour     // less than this and a rate means nothing
	batteryNote    = "From the strap's own log, so it is only as fresh as the last history sync. Hours left is an estimate at the recent drain rate."
)

// pt is one battery reading.
type pt struct {
	t   time.Time
	soc float64
}

// ReadBattery reads the battery level and recent drain from the stored console
// logs.
func ReadBattery(db *strapdb.DB) (Battery, error) {
	var bodies [][]byte
	// The newest packets are enough: the drain rate looks back 6 hours, and a console line is split over a few
	// packets, so this covers well over a day. Reading only the tail keeps the call fast as the database grows.
	if err := db.RawBodiesTail(batteryTailPackets, func(b []byte) bool {
		if len(b) > 0 && b[0] == whoopble.TypeConsoleLog {
			bodies = append(bodies, append([]byte(nil), b...))
		}
		return true
	}); err != nil {
		return Battery{Note: batteryNote}, err
	}
	var pts []pt
	for _, l := range whoopble.ConsoleLines(bodies) {
		if soc, ok := whoopble.BatterySOC(l.Text); ok && l.Time.Year() >= 2020 { // a log on the unset clock has no real time
			pts = append(pts, pt{l.Time, soc})
		}
	}
	// A reading that jumps more than 5 points away from BOTH neighbours is a damaged log line, not the battery (the
	// level moves about a point an hour). A real step, like plugging in to charge, differs from only one side.
	sort.Slice(pts, func(i, j int) bool { return pts[i].t.Before(pts[j].t) })
	if len(pts) >= 3 {
		kept := make([]pt, 0, len(pts))
		for i, p := range pts {
			prevOK := i == 0 || math.Abs(p.soc-pts[i-1].soc) <= 5
			nextOK := i == len(pts)-1 || math.Abs(p.soc-pts[i+1].soc) <= 5
			if prevOK || nextOK {
				kept = append(kept, p)
			}
		}
		pts = kept
	}
	out := Battery{Points: len(pts), Note: batteryNote}
	if len(pts) == 0 {
		return out, nil
	}
	// Lines can repeat when a burst is resent, and arrive in packet order: take the newest by time.
	last := pts[0]
	for _, p := range pts {
		if p.t.After(last.t) {
			last = p
		}
	}
	out.Have, out.SOC, out.At = true, last.soc, last.t

	// The recent history for drawing: sorted by time, one point per reading, thinned evenly.
	sort.Slice(pts, func(i, j int) bool { return pts[i].t.Before(pts[j].t) })
	var recent []pt
	for _, p := range pts {
		if last.t.Sub(p.t) <= 48*time.Hour && (len(recent) == 0 || p.t.After(recent[len(recent)-1].t)) {
			recent = append(recent, p)
		}
	}
	stride := (len(recent) + MaxBatterySeries - 1) / MaxBatterySeries
	if stride < 1 {
		stride = 1
	}
	for i := 0; i < len(recent); i += stride {
		out.Series = append(out.Series, BatteryPoint{recent[i].t.UnixMilli(), recent[i].soc})
	}
	if n := len(recent); n > 0 && (len(out.Series) == 0 || out.Series[len(out.Series)-1].T != recent[n-1].t.UnixMilli()) {
		out.Series = append(out.Series, BatteryPoint{recent[n-1].t.UnixMilli(), recent[n-1].soc}) // always end on the latest reading
	}

	// Least-squares slope of the level over the last few hours.
	var xs, ys []float64
	var first time.Time
	for _, p := range pts {
		if last.t.Sub(p.t) > batteryWindow {
			continue
		}
		if first.IsZero() || p.t.Before(first) {
			first = p.t
		}
		xs, ys = append(xs, p.t.Sub(last.t).Hours()), append(ys, p.soc)
	}
	if len(xs) < 3 || last.t.Sub(first) < batteryMinSpan {
		return out, nil
	}
	var sx, sy, sxx, sxy float64
	n := float64(len(xs))
	for i := range xs {
		sx, sy, sxx, sxy = sx+xs[i], sy+ys[i], sxx+xs[i]*xs[i], sxy+xs[i]*ys[i]
	}
	den := n*sxx - sx*sx
	if den == 0 {
		return out, nil
	}
	slope := (n*sxy - sx*sy) / den // percentage points per hour
	switch {
	case slope > 0.05:
		out.Charging = true
	case slope < -0.05:
		out.PerHour = -slope
		// The last few hours can hold a stretch off the wrist, where the band drains a fifth as fast, and then
		// "hours left" promises far more than a day of wearing it delivers (39 h at 18% when it lasts 16). So the
		// estimate uses the faster of the recent drain and the drain over the last day, counting only the stretches
		// where the level was falling.
		rate := out.PerHour
		if d := dischargeRate(pts, last.t, 24*time.Hour); d > rate {
			rate = d
		}
		out.HoursLeft = out.SOC / rate
	}
	return out, nil
}

// dischargeRate is how fast the level falls while the band is in use, in points an hour, from the last `back`. The
// level is read hour by hour; an hour counts when it has half an hour of readings and the level fell in it, so a
// charge (which raises it) and an unplugged idle hour do not dilute it. The rate is the 75th percentile of those
// hours: the band drains about five times slower off the wrist than on it, and an average over both says it will
// last far longer than a day of wearing it does. Zero when there are not three such hours.
func dischargeRate(pts []pt, end time.Time, back time.Duration) float64 {
	sorted := append([]pt(nil), pts...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].t.Before(sorted[j].t) })
	type hour struct{ drop, span float64 }
	hours := map[int64]*hour{}
	for i := 1; i < len(sorted); i++ {
		a, b := sorted[i-1], sorted[i]
		gap := b.t.Sub(a.t)
		if end.Sub(a.t) > back || gap <= 0 || gap > 3*time.Hour || b.soc >= a.soc {
			continue
		}
		k := a.t.Unix() / 3600
		h := hours[k]
		if h == nil {
			h = &hour{}
			hours[k] = h
		}
		h.drop += a.soc - b.soc
		h.span += gap.Hours()
	}
	var rates []float64
	for _, h := range hours {
		if h.span >= 0.5 {
			rates = append(rates, h.drop/h.span)
		}
	}
	if len(rates) < 3 {
		return 0
	}
	sort.Float64s(rates)
	return rates[(len(rates)*3)/4]
}
