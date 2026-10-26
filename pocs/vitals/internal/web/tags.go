package web

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strconv"
	"time"

	"github.com/rohithIlluri/POC-S/pocs/vitals/internal/entry"
	"github.com/rohithIlluri/POC-S/pocs/vitals/internal/ingest"
	"github.com/rohithIlluri/POC-S/pocs/vitals/internal/strapdb"
)

// TagKinds are the things a stretch of time can be tagged as. The list is closed so that a few weeks of tags add
// up to something comparable; the note carries any detail.
var TagKinds = []string{"caffeine", "nicotine", "alcohol", "stress", "workout", "meal", "heat", "medication", "illness", "other"}

const (
	maxTagSpan = 24 * time.Hour
	maxTagAge  = 90 * 24 * time.Hour
	maxTags    = 20000 // far more than anyone logs; stops a runaway client from filling the file
)

func validTagKind(k string) bool {
	for _, v := range TagKinds {
		if v == k {
			return true
		}
	}
	return false
}

// apiTags lists tags (GET ?from&to, unix ms; default the last 14 days) or adds one (POST).
//
//	POST {"start_ms":..., "end_ms":..., "kind":"caffeine", "note":"flat white"}
func (s *Server) apiTags(w http.ResponseWriter, r *http.Request) {
	db, err := s.database()
	if err != nil {
		apiError(w, http.StatusInternalServerError, "%v", err)
		return
	}
	now := s.Now()
	if r.Method == http.MethodGet {
		from, to := now.Add(-14*24*time.Hour), now.Add(24*time.Hour)
		if v, err := strconv.ParseInt(r.URL.Query().Get("from"), 10, 64); err == nil {
			from = time.UnixMilli(v)
		}
		if v, err := strconv.ParseInt(r.URL.Query().Get("to"), 10, 64); err == nil {
			to = time.UnixMilli(v)
		}
		tags, err := db.Tags(from, to)
		if err != nil {
			apiError(w, http.StatusInternalServerError, "%v", err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"tags": tags, "kinds": TagKinds})
		return
	}
	var in struct {
		StartMs int64  `json:"start_ms"`
		EndMs   int64  `json:"end_ms"`
		Kind    string `json:"kind"`
		Note    string `json:"note"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		apiError(w, http.StatusBadRequest, "bad JSON: %v", err)
		return
	}
	if !validTagKind(in.Kind) {
		apiError(w, http.StatusBadRequest, "kind must be one of %v", TagKinds)
		return
	}
	if in.EndMs == 0 {
		in.EndMs = in.StartMs
	}
	start, end := time.UnixMilli(in.StartMs), time.UnixMilli(in.EndMs)
	switch {
	case in.StartMs <= 0:
		apiError(w, http.StatusBadRequest, "start_ms is required (unix milliseconds)")
		return
	case end.Before(start):
		apiError(w, http.StatusBadRequest, "end_ms is before start_ms")
		return
	case end.Sub(start) > maxTagSpan:
		apiError(w, http.StatusBadRequest, "a tag can cover at most 24 hours")
		return
	case start.After(now.Add(maxSampleAhead)):
		apiError(w, http.StatusBadRequest, "a tag cannot start in the future")
		return
	case start.Before(now.Add(-maxTagAge)):
		apiError(w, http.StatusBadRequest, "a tag cannot be older than 90 days")
		return
	}
	note, err := entry.CleanText("note", in.Note)
	if err != nil {
		apiError(w, http.StatusBadRequest, "%v", err)
		return
	}
	if all, err := db.Tags(time.Unix(0, 0), now.Add(48*time.Hour)); err == nil && len(all) >= maxTags {
		apiError(w, http.StatusConflict, "too many tags: remove some first")
		return
	}
	var id [6]byte
	if _, err := rand.Read(id[:]); err != nil {
		apiError(w, http.StatusInternalServerError, "%v", err)
		return
	}
	t := strapdb.Tag{ID: hex.EncodeToString(id[:]), StartMs: in.StartMs, EndMs: in.EndMs, Kind: in.Kind, Note: note, CreatedMs: now.UnixMilli()}
	if err := db.PutTag(t); err != nil {
		apiError(w, http.StatusInternalServerError, "%v", err)
		return
	}
	writeJSON(w, http.StatusOK, t)
}

// apiTagDelete removes a tag. POST {"id":"..."}
func (s *Server) apiTagDelete(w http.ResponseWriter, r *http.Request) {
	var in struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil || in.ID == "" {
		apiError(w, http.StatusBadRequest, "send the id of the tag to remove")
		return
	}
	db, err := s.database()
	if err != nil {
		apiError(w, http.StatusInternalServerError, "%v", err)
		return
	}
	found, err := db.DeleteTag(in.ID)
	switch {
	case err != nil:
		apiError(w, http.StatusInternalServerError, "%v", err)
	case !found:
		apiError(w, http.StatusNotFound, "no such tag")
	default:
		writeJSON(w, http.StatusOK, map[string]bool{"removed": true})
	}
}

// apiTagEffects measures how heart rate answered each tag in the last N days (default 30).
//
//	GET /api/tags/effects?days=30
func (s *Server) apiTagEffects(w http.ResponseWriter, r *http.Request) {
	days := 30
	if v, err := strconv.Atoi(r.URL.Query().Get("days")); err == nil && v >= 1 && v <= 90 {
		days = v
	}
	db, err := s.database()
	if err != nil {
		apiError(w, http.StatusInternalServerError, "%v", err)
		return
	}
	now := s.Now()
	tags, err := db.Tags(now.AddDate(0, 0, -days), now.Add(time.Hour))
	if err != nil {
		apiError(w, http.StatusInternalServerError, "%v", err)
		return
	}
	effs, kinds, err := ingest.TagEffects(db, tags, now)
	if err != nil {
		apiError(w, http.StatusInternalServerError, "%v", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"tags": effs, "kinds": kinds, "days": days})
}
