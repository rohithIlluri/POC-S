package web

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
)

func tagBody(kind string, startOffset time.Duration, extra string) string {
	return fmt.Sprintf(`{"start_ms":%d,"kind":%q%s}`, now.Add(startOffset).UnixMilli(), kind, extra)
}

func TestTagsAreAddedListedAndRemoved(t *testing.T) {
	c := newClient(t)
	c.page() // learns the token
	w := c.jsonPost("/api/tags", tagBody("caffeine", -30*time.Minute, `,"note":"flat white"`), nil)
	if w.Code != 200 {
		t.Fatalf("add: %d %s", w.Code, w.Body)
	}
	var added struct {
		ID, Kind, Note string
	}
	json.Unmarshal(w.Body.Bytes(), &added)
	if added.ID == "" || added.Kind != "caffeine" || added.Note != "flat white" {
		t.Fatalf("added %+v", added)
	}
	list := c.do("GET", "/api/tags", nil, nil)
	if list.Code != 200 || !strings.Contains(list.Body.String(), added.ID) || !strings.Contains(list.Body.String(), `"kinds"`) {
		t.Fatalf("list: %d %s", list.Code, list.Body)
	}
	if w := c.jsonPost("/api/tags/delete", `{"id":"`+added.ID+`"}`, nil); w.Code != 200 {
		t.Fatalf("delete: %d %s", w.Code, w.Body)
	}
	if w := c.jsonPost("/api/tags/delete", `{"id":"`+added.ID+`"}`, nil); w.Code != http.StatusNotFound {
		t.Errorf("second delete: %d, want 404", w.Code)
	}
}

func TestTagsRefuseWhatCannotBeRight(t *testing.T) {
	c := newClient(t)
	c.page()
	for name, body := range map[string]string{
		"unknown kind":     tagBody("juice", -time.Minute, ""),
		"no start":         `{"kind":"stress"}`,
		"in the future":    tagBody("stress", time.Hour, ""),
		"older than 90 d":  tagBody("stress", -91*24*time.Hour, ""),
		"ends before":      fmt.Sprintf(`{"start_ms":%d,"end_ms":%d,"kind":"workout"}`, now.UnixMilli(), now.Add(-time.Hour).UnixMilli()),
		"longer than 24 h": fmt.Sprintf(`{"start_ms":%d,"end_ms":%d,"kind":"workout"}`, now.Add(-30*time.Hour).UnixMilli(), now.UnixMilli()),
		"control chars":    tagBody("stress", -time.Minute, `,"note":"a\u0007b"`),
		"long note":        tagBody("stress", -time.Minute, `,"note":"`+strings.Repeat("x", 300)+`"`),
		"not json":         `{`,
	} {
		if w := c.jsonPost("/api/tags", body, nil); w.Code != http.StatusBadRequest {
			t.Errorf("%s: status %d, want 400 (%s)", name, w.Code, w.Body)
		}
	}
}

func TestTagWritesNeedTheTokenAndSameOrigin(t *testing.T) {
	c := newClient(t)
	c.page()
	if w := c.jsonPost("/api/tags", tagBody("stress", -time.Minute, ""), func(r *http.Request) { r.Header.Set("X-CSRF-Token", "wrong") }); w.Code != http.StatusForbidden {
		t.Errorf("wrong token: %d, want 403", w.Code)
	}
	if w := c.jsonPost("/api/tags", tagBody("stress", -time.Minute, ""), func(r *http.Request) { r.Header.Set("Origin", "http://evil.example") }); w.Code != http.StatusForbidden {
		t.Errorf("cross-origin: %d, want 403", w.Code)
	}
	if w := c.jsonPost("/api/tags/delete", `{"id":"x"}`, func(r *http.Request) { r.Header.Set("X-CSRF-Token", "wrong") }); w.Code != http.StatusForbidden {
		t.Errorf("delete with wrong token: %d, want 403", w.Code)
	}
}

func TestTagEffectsEndpointAnswersWithNothingToMeasure(t *testing.T) {
	c := newClient(t)
	w := c.do("GET", "/api/tags/effects", nil, nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"kinds":[]`) {
		t.Errorf("%d %s", w.Code, w.Body)
	}
}
