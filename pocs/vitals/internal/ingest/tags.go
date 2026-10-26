package ingest

import (
	"sort"
	"time"

	"github.com/rohithIlluri/POC-S/pocs/vitals/internal/strapdb"
)

// What a tag did to the heart. For each tag the heart rate before it is compared with the heart rate after it, so a
// wearer who tags "coffee" for a few weeks can see how their own heart rate answers coffee. This describes an
// association in one person's recording; a rise after a tag is not proof the tag caused it.
const (
	tagBaselineWindow = 30 * time.Minute // heart rate before the tag
	tagResponseWindow = 90 * time.Minute // heart rate after it
	tagBucket         = 5 * time.Minute
	tagMinElapsed     = 15 * time.Minute // a tag younger than this has no response to read yet
	tagMinBaseline    = 300              // samples (about 5 minutes) needed before the tag
	tagMinBucket      = 120              // samples (about 2 minutes) needed for a 5-minute bucket to count
	tagCleanGap       = 90 * time.Minute // another tag this close muddies the reading
)

// TagEffect is one tag's response.
type TagEffect struct {
	ID            string  `json:"id"`
	Kind          string  `json:"kind"`
	StartMs       int64   `json:"start_ms"`
	Baseline      float64 `json:"baseline"`        // mean heart rate in the 30 minutes before
	Peak          float64 `json:"peak"`            // highest 5-minute mean in the 90 minutes after
	Delta         float64 `json:"delta"`           // Peak - Baseline
	MinutesToPeak float64 `json:"minutes_to_peak"` // from the tag to the start of the peak bucket
	Ok            bool    `json:"ok"`              // enough data both sides, and the tag is old enough
	Clean         bool    `json:"clean"`           // no other tag within 90 minutes either way
	Why           string  `json:"why,omitempty"`   // when not Ok
}

// KindEffect is the average over one kind's clean tags.
type KindEffect struct {
	Kind              string  `json:"kind"`
	N                 int     `json:"n"`
	MeanDelta         float64 `json:"mean_delta"`
	MeanMinutesToPeak float64 `json:"mean_minutes_to_peak"`
}

// TagEffects measures every tag in the list against the recording as it stands at now.
func TagEffects(db *strapdb.DB, tags []strapdb.Tag, now time.Time) ([]TagEffect, []KindEffect, error) {
	out := make([]TagEffect, 0, len(tags))
	byKind := map[string][]TagEffect{}
	for _, t := range tags {
		e := TagEffect{ID: t.ID, Kind: t.Kind, StartMs: t.StartMs, Clean: true}
		start := time.UnixMilli(t.StartMs)
		for _, o := range tags {
			if o.ID != t.ID {
				if gap := time.Duration(abs64(o.StartMs-t.StartMs)) * time.Millisecond; gap < tagCleanGap {
					e.Clean = false
				}
			}
		}
		if now.Sub(start) < tagMinElapsed {
			e.Why = "too recent: the response needs about 15 minutes"
			out = append(out, e)
			continue
		}
		var bSum float64
		var bN int
		if err := db.Samples(start.Add(-tagBaselineWindow), start, func(s strapdb.Sample) bool {
			if !s.OffWrist && s.HR > 0 {
				bSum += float64(s.HR)
				bN++
			}
			return true
		}); err != nil {
			return nil, nil, err
		}
		if bN < tagMinBaseline {
			e.Why = "not enough heart rate in the 30 minutes before"
			out = append(out, e)
			continue
		}
		e.Baseline = bSum / float64(bN)
		end := start.Add(tagResponseWindow)
		if end.After(now) {
			end = now
		}
		type bucket struct {
			sum float64
			n   int
		}
		buckets := map[int]*bucket{}
		if err := db.Samples(start, end, func(s strapdb.Sample) bool {
			if s.OffWrist || s.HR == 0 {
				return true
			}
			i := int(s.Time.Sub(start) / tagBucket)
			b := buckets[i]
			if b == nil {
				b = &bucket{}
				buckets[i] = b
			}
			b.sum += float64(s.HR)
			b.n++
			return true
		}); err != nil {
			return nil, nil, err
		}
		// In order, so that when several buckets tie for the peak the earliest is the answer, every time.
		idx := make([]int, 0, len(buckets))
		for i := range buckets {
			idx = append(idx, i)
		}
		sort.Ints(idx)
		best, bestI := 0.0, -1
		for _, i := range idx {
			if b := buckets[i]; b.n >= tagMinBucket && b.sum/float64(b.n) > best {
				best, bestI = b.sum/float64(b.n), i
			}
		}
		if bestI < 0 {
			e.Why = "not enough heart rate after the tag"
			out = append(out, e)
			continue
		}
		e.Peak, e.Delta = best, best-e.Baseline
		e.MinutesToPeak = float64(bestI) * tagBucket.Minutes()
		e.Ok = true
		out = append(out, e)
		if e.Clean {
			byKind[t.Kind] = append(byKind[t.Kind], e)
		}
	}
	kinds := make([]KindEffect, 0, len(byKind))
	for k, es := range byKind {
		ke := KindEffect{Kind: k, N: len(es)}
		for _, e := range es {
			ke.MeanDelta += e.Delta
			ke.MeanMinutesToPeak += e.MinutesToPeak
		}
		ke.MeanDelta /= float64(len(es))
		ke.MeanMinutesToPeak /= float64(len(es))
		kinds = append(kinds, ke)
	}
	sort.Slice(kinds, func(i, j int) bool { return kinds[i].Kind < kinds[j].Kind })
	return out, kinds, nil
}

func abs64(v int64) int64 {
	if v < 0 {
		return -v
	}
	return v
}
