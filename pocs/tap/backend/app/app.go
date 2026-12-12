// Package app boots tapd: configuration, secrets, store, HTTP server and
// graceful shutdown. Both entry points use it: backend/cmd/tapd for local
// runs and containers, and cmd/server for Vercel, whose Go preset looks for
// cmd/server/main.go and sets PORT.
package app

import (
	"context"
	"crypto/ecdsa"
	"crypto/rand"
	"crypto/x509"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/rohithIlluri/POC-S/pocs/tap/backend/internal/server"
	"github.com/rohithIlluri/POC-S/pocs/tap/backend/internal/store"
	"github.com/rohithIlluri/POC-S/pocs/tap/protocol"
	"github.com/rohithIlluri/POC-S/pocs/tap/web"
)

type Options struct {
	Addr  string
	Dev   bool // print a generated admin token when TAP_ADMIN_TOKEN is unset
	DBURL string
}

func Run(o Options) error {
	cfg, err := server.DefaultConfig()
	if err != nil {
		return err
	}
	cfg.Static = web.FS
	cfg.AdminToken = os.Getenv("TAP_ADMIN_TOKEN")
	if cfg.AdminToken == "" && o.Dev {
		b := make([]byte, 12)
		_, _ = rand.Read(b)
		cfg.AdminToken = hex.EncodeToString(b)
		log.Printf("dev admin token for /admin.html: %s (set TAP_ADMIN_TOKEN to choose one)", cfg.AdminToken)
	}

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
		// A persistent store needs a stable receipt key, so receipts issued
		// before a redeploy still verify.
		if cfg.ReceiptKey, err = loadReceiptKey(st); err != nil {
			return err
		}
		cfg.Persistent = true
		log.Print("store: postgres (migrations applied)")
	} else {
		log.Print("store: in-memory (data and receipt key are lost on restart)")
	}

	srv, err := server.New(cfg, st)
	if err != nil {
		return err
	}
	log.Printf("tapd listening on %s", o.Addr)
	hs := &http.Server{Addr: o.Addr, Handler: srv, ReadHeaderTimeout: 5 * time.Second}
	errc := make(chan error, 1)
	go func() {
		if err := hs.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
			errc <- err
		}
	}()

	// Cloud Run and Vercel send SIGTERM before stopping an instance: finish
	// in-flight claims (they wait up to 10 s for a partner), then drain the
	// event worker's queue.
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGTERM, os.Interrupt)
	select {
	case err := <-errc:
		return err
	case <-stop:
	}
	log.Print("shutting down: finishing requests, draining event queue")
	ctx, cancel := context.WithTimeout(context.Background(), 9*time.Second)
	defer cancel()
	if err := hs.Shutdown(ctx); err != nil {
		log.Printf("shutdown: %v", err)
	}
	srv.Close()
	log.Print("stopped")
	return nil
}

// GenSecrets prints a fresh TAP_RECEIPT_KEY as a shell export.
func GenSecrets() error {
	key, err := newReceiptKey()
	if err != nil {
		return err
	}
	fmt.Printf("export TAP_RECEIPT_KEY=%s\n", key)
	return nil
}

func newReceiptKey() (string, error) {
	key, err := protocol.GenerateDeviceKey()
	if err != nil {
		return "", err
	}
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return "", err
	}
	return protocol.B64.EncodeToString(der), nil
}

// loadReceiptKey takes the receipt key from TAP_RECEIPT_KEY when set (the
// stronger option: a secret manager or KMS can hold it). Otherwise the first
// instance to start creates it in the database and every later instance
// reads the same value, so a deployment needs no setup.
func loadReceiptKey(st store.Store) (*ecdsa.PrivateKey, error) {
	keyB64 := os.Getenv("TAP_RECEIPT_KEY")
	if keyB64 == "" {
		fresh, err := newReceiptKey()
		if err != nil {
			return nil, err
		}
		if err := st.Tx(func(tx store.Tx) error {
			keyB64 = tx.Secret("receipt_key", func() string { return fresh })
			return nil
		}); err != nil {
			return nil, fmt.Errorf("receipt key: %w", err)
		}
		log.Print("receipt key: from the database")
	}
	der, err := protocol.B64.DecodeString(keyB64)
	if err != nil {
		return nil, fmt.Errorf("TAP_RECEIPT_KEY: %w", err)
	}
	parsed, err := x509.ParsePKCS8PrivateKey(der)
	if err != nil {
		return nil, fmt.Errorf("TAP_RECEIPT_KEY: %w", err)
	}
	key, ok := parsed.(*ecdsa.PrivateKey)
	if !ok {
		return nil, errors.New("TAP_RECEIPT_KEY must be a P-256 ECDSA key")
	}
	return key, nil
}

// EnvOr returns the environment variable key, or def when it is unset.
func EnvOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}
