package server

import (
	"testing"
	"time"
)

func TestWeekEnd(t *testing.T) {
	for _, c := range []struct{ at, want string }{
		{"2026-12-07T00:00:00Z", "2026-12-14T00:00:00Z"}, // Monday start
		{"2026-12-12T15:04:05Z", "2026-12-14T00:00:00Z"}, // Saturday
		{"2026-12-13T23:59:59Z", "2026-12-14T00:00:00Z"}, // Sunday night
		{"2026-12-31T12:00:00Z", "2027-01-04T00:00:00Z"}, // across the year
	} {
		at, _ := time.Parse(time.RFC3339, c.at)
		if got := weekEnd(at).Format(time.RFC3339); got != c.want {
			t.Errorf("weekEnd(%s) = %s, want %s", c.at, got, c.want)
		}
		if isoWeek(at) == isoWeek(weekEnd(at)) {
			t.Errorf("weekEnd(%s) is still in week %s", c.at, isoWeek(at))
		}
	}
}
