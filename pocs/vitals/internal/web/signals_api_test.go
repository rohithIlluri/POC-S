package web

import (
	"encoding/json"
	"strconv"
	"testing"
	"time"
)

func TestSignalsAndBeatsEndpointsValidateTheirWindow(t *testing.T) {
	c := newClient(t)
	from, to := now.Add(-time.Hour).UnixMilli(), now.UnixMilli()
	q := "?from=" + strconv.FormatInt(from, 10) + "&to=" + strconv.FormatInt(to, 10)
	for _, bad := range []string{"/api/signals", "/api/signals?from=1&to=1", "/api/signals" + q + "&step=0", "/api/signals" + q + "&step=99999", "/api/beats", "/api/beats" + q + "&max=3"} {
		if w := c.do("GET", bad, nil, nil); w.Code != 400 {
			t.Errorf("GET %s = %d, want 400", bad, w.Code)
		}
	}
	w := c.do("GET", "/api/signals"+q+"&step=60", nil, nil)
	if w.Code != 200 {
		t.Fatalf("GET signals = %d %s", w.Code, w.Body.String())
	}
	var sig struct {
		T    []int64 `json:"t"`
		Step int     `json:"step"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &sig); err != nil || sig.Step != 60 {
		t.Errorf("signals body %q: %v", w.Body.String(), err)
	}
	if w := c.do("GET", "/api/beats"+q, nil, nil); w.Code != 200 {
		t.Errorf("GET beats = %d", w.Code)
	}
}
