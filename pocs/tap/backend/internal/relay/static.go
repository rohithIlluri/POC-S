package relay

import (
	"crypto/sha256"
	"encoding/hex"
	"io/fs"
	"net/http"
	"path"
	"strings"
)

// static serves the web app with a content hash as its ETag. The files are
// revalidated on every load (so a fix reaches phones at once) but an
// unchanged file costs a 304 with no body instead of a full download.
type static struct {
	files http.Handler
	etag  map[string]string // "/app.js" -> `"hash"`
}

func newStatic(fsys fs.FS) http.Handler {
	s := &static{files: http.FileServerFS(fsys), etag: map[string]string{}}
	_ = fs.WalkDir(fsys, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if b, err := fs.ReadFile(fsys, p); err == nil {
			sum := sha256.Sum256(b)
			s.etag["/"+p] = `"` + hex.EncodeToString(sum[:8]) + `"`
		}
		return nil
	})
	s.etag["/"] = s.etag["/index.html"]
	return s
}

func (s *static) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if tag, ok := s.etag[path.Clean(r.URL.Path)]; ok {
		w.Header().Set("ETag", tag)
		if inm := r.Header.Get("If-None-Match"); inm != "" && strings.Contains(inm, tag) {
			w.WriteHeader(http.StatusNotModified)
			return
		}
	}
	s.files.ServeHTTP(w, r)
}
