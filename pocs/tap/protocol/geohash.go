package protocol

import (
	"math"
	"strings"
)

const geohashAlphabet = "0123456789bcdefghjkmnpqrstuvwxyz"

// Geohash encodes a coordinate at the given precision. Phones call it with
// precision 7 (about 150 m) so raw GPS never leaves the device.
func Geohash(lat, lon float64, precision int) string {
	latLo, latHi, lonLo, lonHi := -90.0, 90.0, -180.0, 180.0
	var sb strings.Builder
	bit, ch, even := 0, 0, true
	for sb.Len() < precision {
		if even {
			mid := (lonLo + lonHi) / 2
			if lon >= mid {
				ch |= 1 << (4 - bit)
				lonLo = mid
			} else {
				lonHi = mid
			}
		} else {
			mid := (latLo + latHi) / 2
			if lat >= mid {
				ch |= 1 << (4 - bit)
				latLo = mid
			} else {
				latHi = mid
			}
		}
		even = !even
		if bit < 4 {
			bit++
		} else {
			sb.WriteByte(geohashAlphabet[ch])
			bit, ch = 0, 0
		}
	}
	return sb.String()
}

// IsGeohash reports whether s uses only geohash characters.
func IsGeohash(s string) bool {
	for _, r := range s {
		if !strings.ContainsRune(geohashAlphabet, r) {
			return false
		}
	}
	return true
}

// GeohashCenter decodes a geohash to the centre of its cell.
func GeohashCenter(gh string) (lat, lon float64) {
	latLo, latHi, lonLo, lonHi := -90.0, 90.0, -180.0, 180.0
	even := true
	for _, r := range gh {
		v := strings.IndexRune(geohashAlphabet, r)
		for bit := 4; bit >= 0; bit-- {
			on := v>>bit&1 == 1
			if even {
				if mid := (lonLo + lonHi) / 2; on {
					lonLo = mid
				} else {
					lonHi = mid
				}
			} else {
				if mid := (latLo + latHi) / 2; on {
					latLo = mid
				} else {
					latHi = mid
				}
			}
			even = !even
		}
	}
	return (latLo + latHi) / 2, (lonLo + lonHi) / 2
}

// GeohashDistanceM is the great-circle distance in metres between the
// centres of two geohash cells.
func GeohashDistanceM(a, b string) float64 {
	lat1, lon1 := GeohashCenter(a)
	lat2, lon2 := GeohashCenter(b)
	rad := math.Pi / 180
	dLat, dLon := (lat2-lat1)*rad, (lon2-lon1)*rad
	h := math.Sin(dLat/2)*math.Sin(dLat/2) + math.Cos(lat1*rad)*math.Cos(lat2*rad)*math.Sin(dLon/2)*math.Sin(dLon/2)
	return 2 * 6371000 * math.Asin(math.Sqrt(h))
}
