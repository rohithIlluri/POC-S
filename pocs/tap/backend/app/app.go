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
	Addr string
	// DevOTP returns sign-in codes in the response. Preview turns it on
	// whenever no SMS provider is configured, so a fresh deployment works
	// before Twilio is set up; the app says so on its sign-in screen.
	DevOTP  bool
	Preview bool
	DBURL   string
}

func Run(o Options) error {
	cfg, err := server.DefaultConfig()
	if err != nil {
		return err
	}
	cfg.Static = web.FS
	if cfg.SMS, err = server.TwilioFromEnv(os.Getenv); err != nil {
		return err
	}
	cfg.DevOTP = o.DevOTP || (o.Preview && cfg.SMS == nil)
	cfg.AdminToken = os.Getenv("TAP_ADMIN_TOKEN")
	if cfg.AdminToken == "" && o.DevOTP {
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
		// A persistent store needs stable secrets: the salt finds returning
		// users by phone, the key keeps old receipts verifiable.
		if cfg.PhoneSalt, cfg.ReceiptKey, err = loadSecrets(st); err != nil {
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
	switch {
	case cfg.SMS != nil:
		log.Print("sign-in: SMS via Twilio")
	case cfg.DevOTP:
		log.Print("sign-in: preview (codes are shown in the app, not sent by SMS)")
	default:
		log.Print("warning: no SMS provider is configured; nobody can sign in (set TWILIO_* or run with -dev)")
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

// GenSecrets prints a fresh TAP_PHONE_SALT and TAP_RECEIPT_KEY as exports.
func GenSecrets() error {
	salt, key, err := newSecrets()
	if err != nil {
		return err
	}
	fmt.Printf("export TAP_PHONE_SALT=%s\nexport TAP_RECEIPT_KEY=%s\n", salt, key)
	return nil
}

func newSecrets() (saltHex, keyB64 string, err error) {
	salt := make([]byte, 32)
	if _, err := rand.Read(salt); err != nil {
		return "", "", err
	}
	key, err := protocol.GenerateDeviceKey()
	if err != nil {
		return "", "", err
	}
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return "", "", err
	}
	return hex.EncodeToString(salt), protocol.B64.EncodeToString(der), nil
}

// loadSecrets takes the salt and receipt key from the environment when set
// (the stronger option: a secret manager or KMS can hold them). Otherwise
// the first instance to start creates them in the database and every later
// instance reads the same values, so a deployment needs no setup.
func loadSecrets(st store.Store) ([]byte, *ecdsa.PrivateKey, error) {
	saltHex, keyB64 := os.Getenv("TAP_PHONE_SALT"), os.Getenv("TAP_RECEIPT_KEY")
	if (saltHex == "") != (keyB64 == "") {
		return nil, nil, errors.New("set both TAP_PHONE_SALT and TAP_RECEIPT_KEY, or neither")
	}
	if saltHex == "" {
		fresh := func() (string, string) {
			s, k, err := newSecrets()
			if err != nil {
				panic(err) // crypto/rand failing is unrecoverable
			}
			return s, k
		}
		s, k := fresh()
		if err := st.Tx(func(tx store.Tx) error {
			saltHex = tx.Secret("phone_salt", func() string { return s })
			keyB64 = tx.Secret("receipt_key", func() string { return k })
			return nil
		}); err != nil {
			return nil, nil, fmt.Errorf("server secrets: %w", err)
		}
		log.Print("secrets: phone salt and receipt key from the database")
	}
	return parseSecrets(saltHex, keyB64)
}

func parseSecrets(saltHex, keyB64 string) ([]byte, *ecdsa.PrivateKey, error) {
	salt, err := hex.DecodeString(saltHex)
	if err != nil || len(salt) < 16 {
		return nil, nil, errors.New("TAP_PHONE_SALT must be at least 16 bytes of hex")
	}
	der, err := protocol.B64.DecodeString(keyB64)
	if err != nil {
		return nil, nil, fmt.Errorf("TAP_RECEIPT_KEY: %w", err)
	}
	parsed, err := x509.ParsePKCS8PrivateKey(der)
	if err != nil {
		return nil, nil, fmt.Errorf("TAP_RECEIPT_KEY: %w", err)
	}
	key, ok := parsed.(*ecdsa.PrivateKey)
	if !ok {
		return nil, nil, errors.New("TAP_RECEIPT_KEY must be a P-256 ECDSA key")
	}
	return salt, key, nil
}

// EnvOr returns the environment variable key, or def when it is unset.
func EnvOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}
