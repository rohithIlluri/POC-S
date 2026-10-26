package strapdb

import (
	"testing"
	"time"
)

func samplesIn(t *testing.T, d *DB, from, to time.Time) []Sample {
	t.Helper()
	var got []Sample
	if err := d.Samples(from, to, func(s Sample) bool { got = append(got, s); return true }); err != nil {
		t.Fatal(err)
	}
	return got
}

// The live stream and the downloaded recording describe the same seconds. A live sample beside a downloaded one
// is the same heartbeat and must not be counted again; one with no download beside it must stay.
func TestALiveSampleBesideADownloadedOneIsNotCountedTwice(t *testing.T) {
	d := open(t)
	t0 := time.Date(2026, 10, 24, 22, 0, 0, 0, time.UTC)
	ms := func(n int) time.Time { return t0.Add(time.Duration(n) * time.Millisecond) }
	err := d.PutSamples([]Sample{
		{Time: ms(300), HR: 60, RR: []uint16{1000}, Source: Realtime},  // before a download within the window: duplicate
		{Time: ms(600), HR: 61, RR: []uint16{1000}, Source: History},   // the download
		{Time: ms(1300), HR: 60, RR: []uint16{1000}, Source: Realtime}, // after the download within the window: duplicate
		{Time: ms(1560), HR: 62, RR: []uint16{1000}, Source: History},
		{Time: ms(5000), HR: 63, Source: Realtime}, // nothing downloaded beside it: kept
		{Time: ms(9000), HR: 64, Source: Realtime}, // likewise, and last: kept
	})
	if err != nil {
		t.Fatal(err)
	}
	got := samplesIn(t, d, t0, t0.Add(time.Minute))
	var hr []uint8
	for _, s := range got {
		hr = append(hr, s.HR)
	}
	want := []uint8{61, 62, 63, 64}
	if len(hr) != len(want) {
		t.Fatalf("heart rates %v, want %v", hr, want)
	}
	for i := range want {
		if hr[i] != want[i] {
			t.Fatalf("heart rates %v, want %v", hr, want)
		}
	}
}

// Two records in one second used to overwrite each other because samples were keyed by whole seconds.
func TestTwoHistorySamplesInOneSecondAreBothKept(t *testing.T) {
	d := open(t)
	t0 := time.Date(2026, 10, 24, 22, 0, 5, 0, time.UTC)
	if err := d.PutSamples([]Sample{
		{Time: t0.Add(100 * time.Millisecond), HR: 60, Source: History},
		{Time: t0.Add(900 * time.Millisecond), HR: 61, Source: History},
	}); err != nil {
		t.Fatal(err)
	}
	if got := samplesIn(t, d, t0.Add(-time.Second), t0.Add(2*time.Second)); len(got) != 2 {
		t.Fatalf("got %d samples, want both", len(got))
	}
}
