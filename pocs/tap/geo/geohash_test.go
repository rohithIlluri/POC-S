package geo

import (
	"math"
	"testing"
)

func TestGeohash(t *testing.T) {
	// Reference value from the geohash definition (Wikipedia worked example).
	if got := Geohash(42.6, -5.6, 5); got != "ezs42" {
		t.Errorf("geohash = %q", got)
	}
	if !IsGeohash("9yzgez3k") || IsGeohash("9yzga") || IsGeohash("9yzg<") {
		t.Error("IsGeohash")
	}
}

func TestGeohashDistance(t *testing.T) {
	arch := Geohash(38.6247, -90.1848, 7)
	if d := GeohashDistanceM(arch, arch); d != 0 {
		t.Fatalf("same cell: %f", d)
	}
	lat, lon := GeohashCenter(arch)
	if math.Abs(lat-38.6247) > 0.001 || math.Abs(lon+90.1848) > 0.001 {
		t.Fatalf("center %f,%f", lat, lon)
	}
	ny := Geohash(40.7128, -74.0060, 7)
	if d := GeohashDistanceM(arch, ny); d < 1_390_000 || d > 1_420_000 {
		t.Fatalf("St. Louis to New York: %.0f m", d)
	}
}
