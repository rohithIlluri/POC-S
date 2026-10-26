package web

import (
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/rohithIlluri/POC-S/pocs/vitals/internal/whoopble"
)

func TestStrapClockCommand(t *testing.T) {
	c := newClient(t)
	w := c.do("GET", fmt.Sprintf("/strap/clock-command?t=%d", now.UnixMilli()), nil, nil)
	if w.Code != 200 {
		t.Fatalf("GET /strap/clock-command = %d", w.Code)
	}
	if cc := w.Header().Get("Cache-Control"); !strings.Contains(cc, "no-store") {
		t.Errorf("Cache-Control = %q; a stale clock command must never be cached", cc)
	}
	frame, err := hex.DecodeString(strings.TrimSpace(w.Body.String()))
	if err != nil {
		t.Fatal(err)
	}
	body, err := whoopble.Parse(frame)
	if err != nil {
		t.Fatal(err)
	}
	if len(body) != 12 || body[0] != whoopble.TypeCommand || body[2] != whoopble.CmdSetClock {
		t.Fatalf("body = %x", body)
	}
	if got, want := int64(binary.LittleEndian.Uint32(body[3:7])), now.Unix(); got != want {
		t.Errorf("seconds = %d, want the server's clock %d", got, want)
	}
}

func TestClockButtonIsOnThePage(t *testing.T) {
	page := newClient(t).page()
	if !strings.Contains(page, `id="strap-clock"`) {
		t.Error("dashboard has no Set strap clock button")
	}
}

func TestDashboardIsTheBandShell(t *testing.T) {
	c := newClient(t)
	page := c.page()
	// Six sections, the live chip, the module entry point, and every control the Bluetooth script drives.
	for _, id := range []string{`id="view-today"`, `id="view-sleep"`, `id="view-heart"`, `id="view-activity"`, `id="view-body"`, `id="view-band"`,
		`id="live-chip"`, `src="/static/ui/main.js"`, `src="/static/strap.js"`, `id="strap-connect"`, `id="strap-sync"`, `id="strap-clock"`, `id="strap-status"`, `id="strap-bpm"`, `id="strap-form"`} {
		if !strings.Contains(page, id) {
			t.Errorf("dashboard is missing %s", id)
		}
	}
	// None of the old manual-log or WHOOP-account sections are on the page any more.
	for _, gone := range []string{"Log something", "developer.whoop.com", `class="tiles"`} {
		if strings.Contains(page, gone) {
			t.Errorf("the band-only page still contains %q", gone)
		}
	}
	// The interface reads only the local read-only API: check the modules name every endpoint they depend on.
	var js strings.Builder
	for _, f := range []string{"store.js", "views/today.js", "views/sleep.js", "views/heart.js", "views/band.js"} {
		js.WriteString(c.do("GET", "/static/ui/"+f, nil, nil).Body.String())
	}
	for _, want := range []string{"/api/status", "/api/day", "/api/sleep", "/api/signals", "/api/beats", "/api/battery", "/api/trend", "/api/health", "/api/history/status"} {
		if !strings.Contains(js.String(), want) {
			t.Errorf("the interface never calls %s", want)
		}
	}
}

// A frame with the wrong time is the worst thing the page can write to the strap, so the server refuses one whose
// request does not agree with its own clock, and one that does not say what time the page thinks it is.
func TestStrapClockCommandRefusesAMismatchedPageClock(t *testing.T) {
	c := newClient(t)
	for _, tc := range []struct {
		name string
		path string
		want int
	}{
		{"matching", fmt.Sprintf("/strap/clock-command?t=%d", now.UnixMilli()), 200},
		{"a few seconds apart", fmt.Sprintf("/strap/clock-command?t=%d", now.Add(-5*time.Second).UnixMilli()), 200},
		{"hours behind", fmt.Sprintf("/strap/clock-command?t=%d", now.Add(-9*time.Hour).UnixMilli()), 409},
		{"hours ahead", fmt.Sprintf("/strap/clock-command?t=%d", now.Add(2*time.Hour).UnixMilli()), 409},
		{"missing", "/strap/clock-command", 400},
		{"not a number", "/strap/clock-command?t=soon", 400},
	} {
		w := c.do("GET", tc.path, nil, nil)
		if w.Code != tc.want {
			t.Errorf("%s: status %d, want %d", tc.name, w.Code, tc.want)
		}
		if tc.want != 200 && strings.Contains(strings.ToLower(w.Body.String()), "frame") && len(w.Body.String()) > 0 {
			if _, err := hex.DecodeString(strings.TrimSpace(w.Body.String())); err == nil {
				t.Errorf("%s: a refusal must not contain a frame", tc.name)
			}
		}
	}
}
