// Package app boots Tap's switchboard: store, HTTP server and graceful
// shutdown. Both entry points use it: backend/cmd/tapd for local runs and
// containers, and cmd/server for Vercel, whose Go preset looks for
// cmd/server/main.go and sets PORT.
package app

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
	"unicode"

	"github.com/rohithIlluri/POC-S/pocs/tap/backend/internal/relay"
	"github.com/rohithIlluri/POC-S/pocs/tap/backend/internal/store"
	"github.com/rohithIlluri/POC-S/pocs/tap/web"
)

type Options struct {
	Addr  string
	DBURL string // empty: in-memory, for one instance
	// TrustProxy reads callers' addresses from the header the proxy in front
	// sets. Only true when nothing can reach the server without that proxy.
	TrustProxy bool
}

func Run(o Options) error {
	cfg := relay.DefaultConfig()
	cfg.Static = web.FS
	cfg.Blocked = blocked(os.Getenv("TAP_BLOCKED"))

	cfg.TrustProxy = o.TrustProxy
	cfg.Secret = secret(o.DBURL)

	var st store.Store = store.NewMemory()
	if o.DBURL != "" {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		pg, err := store.OpenPostgres(ctx, o.DBURL)
		cancel()
		if err != nil {
			return fmt.Errorf("postgres: %w", err)
		}
		defer pg.Close()
		st = pg
		cfg.Store = "postgres"
		log.Print("store: postgres, shared by every instance; holds only expiring rows")
	} else {
		cfg.Store = "memory"
		log.Print("store: in-memory, for a single instance")
	}

	hs := &http.Server{Addr: o.Addr, Handler: relay.New(cfg, st), ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout: 15 * time.Second, WriteTimeout: 20 * time.Second, IdleTimeout: 60 * time.Second}
	log.Printf("tap listening on %s", o.Addr)
	errc := make(chan error, 1)
	go func() {
		if err := hs.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
			errc <- err
		}
	}()
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGTERM, os.Interrupt)
	select {
	case err := <-errc:
		return err
	case <-stop:
	}
	ctx, cancel := context.WithTimeout(context.Background(), 9*time.Second)
	defer cancel()
	if err := hs.Shutdown(ctx); err != nil {
		log.Printf("shutdown: %v", err)
	}
	log.Print("stopped")
	return nil
}

// secret keys the fingerprints of IP addresses. Instances sharing a database
// must agree on it, and it mustn't be in that database, so it comes from the
// database's URL, password and all.
func secret(dbURL string) []byte {
	if dbURL == "" {
		b := make([]byte, 32)
		_, _ = rand.Read(b)
		return b
	}
	sum := sha256.Sum256([]byte("tap network fingerprints|" + dbURL))
	return sum[:]
}

// blocked reads TAP_BLOCKED: the phone IDs the operator has removed from Tap,
// separated by commas or spaces.
func blocked(list string) map[string]bool {
	out := map[string]bool{}
	for _, id := range strings.FieldsFunc(list, func(r rune) bool { return r == ',' || unicode.IsSpace(r) }) {
		if len(id) != 22 {
			log.Printf("TAP_BLOCKED: %q is not a full 22-character phone ID; ignored", id)
			continue
		}
		out[id] = true
	}
	return out
}

// EnvOr returns the environment variable key, or def when it is unset.
func EnvOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}
