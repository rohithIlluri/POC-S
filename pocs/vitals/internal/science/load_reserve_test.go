package science

import "testing"

// A day of desk work at 95-100 bpm, for someone who rests at 60, is not a hard day. The old scale (a share of
// maximum heart rate) counted every minute of it from 50% of maximum and scored it as strain 19.
func TestSeatedDaytimeHeartRateIsNotTrainingLoad(t *testing.T) {
	iv := []Interval{{HR: 97, Seconds: 8 * 3600}}
	if got := EdwardsTRIMPReserve(iv, 60, 188); got != 0 {
		t.Errorf("load %.0f for 8 h at 97 bpm with a resting rate of 60, want 0", got)
	}
	if old := EdwardsTRIMP(iv, 188); old < 400 {
		t.Fatalf("the old scale gave %.0f; this test is meant to show it was wrong", old)
	}
}

func TestReserveZonesCountRealEffort(t *testing.T) {
	// rest 60, max 188: 40% of reserve is 111 bpm, 50% is 124, 60% 137, 70% 150, 80% 162.
	for _, c := range []struct {
		hr   float64
		zone int
	}{{100, 0}, {110, 0}, {112, 1}, {125, 2}, {140, 3}, {152, 4}, {165, 5}} {
		if got := ZoneOfReserve(c.hr, 60, 188); got != c.zone {
			t.Errorf("zone of %.0f bpm = %d, want %d", c.hr, got, c.zone)
		}
	}
	// 30 minutes at 140 bpm (zone 3) is a load of 90.
	if got := EdwardsTRIMPReserve([]Interval{{HR: 140, Seconds: 1800}}, 60, 188); got < 89 || got > 91 {
		t.Errorf("load %.1f, want 90", got)
	}
}

func TestReserveScaleIsOnlyUsedWithAPlausibleRestingRate(t *testing.T) {
	if PlausibleRest(150, 188) {
		t.Error("150 bpm is not a resting rate for a maximum of 188")
	}
	if !PlausibleRest(58, 188) {
		t.Error("58 bpm is a resting rate")
	}
	if PlausibleRest(0, 188) {
		t.Error("no resting rate is not a resting rate")
	}
}
