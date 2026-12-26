package relay

import (
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"math/big"
	"net/http"
	"strconv"
	"time"
)

// A request is signed by the phone's own P-256 key (WebCrypto ECDSA, raw
// r||s signatures). The headers:
//
//	X-Tap-Key   the public key, raw uncompressed point, base64url
//	X-Tap-Time  milliseconds since the epoch
//	X-Tap-Sig   signature over "METHOD\nPATH\nTIME\nBASE64URL(SHA-256(BODY))"
//
// The device id is the first 22 characters of base64url(SHA-256(key)): a
// fingerprint, not an account.

type caller struct {
	device string
	key    *ecdsa.PublicKey
	keyB64 string
	body   []byte
	net    string // fingerprint of the network it's on, or ""
}

var b64 = base64.RawURLEncoding

func (s *Server) signed(h func(http.ResponseWriter, *http.Request, caller)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		body, err := readBody(r)
		if err != nil {
			s.writeErr(w, err)
			return
		}
		keyB64 := r.Header.Get("X-Tap-Key")
		key, err := parseKey(keyB64)
		if err != nil {
			s.writeErr(w, fail(401, "bad_key", "X-Tap-Key must be a P-256 public key"))
			return
		}
		ms, err := strconv.ParseInt(r.Header.Get("X-Tap-Time"), 10, 64)
		if err != nil || absDur(s.cfg.Now().Sub(time.UnixMilli(ms))) > s.cfg.MaxSkew {
			s.writeErr(w, fail(401, "clock", "X-Tap-Time is missing or this phone's clock is off"))
			return
		}
		sum := sha256.Sum256(body)
		msg := r.Method + "\n" + r.URL.RequestURI() + "\n" + strconv.FormatInt(ms, 10) + "\n" + b64.EncodeToString(sum[:])
		if !verifyWith(key, msg, r.Header.Get("X-Tap-Sig")) {
			s.writeErr(w, fail(401, "bad_signature", "the request signature doesn't match"))
			return
		}
		// A phone the operator removed can still collect its mail and leave the
		// radar, but it can't be seen, send or report.
		if s.cfg.Blocked[DeviceID(keyB64)] && r.Method == "POST" && r.URL.Path != "/v1/inbox" {
			s.writeErr(w, fail(403, "blocked", "this phone has been removed from Tap"))
			return
		}
		h(w, r, caller{device: DeviceID(keyB64), key: key, keyB64: keyB64, body: body, net: s.network(r)})
	}
}

// DeviceID is the fingerprint of a public signing key.
func DeviceID(keyB64 string) string {
	raw, _ := b64.DecodeString(keyB64)
	sum := sha256.Sum256(raw)
	return b64.EncodeToString(sum[:])[:22]
}

func validDevice(id string) bool {
	if len(id) != 22 {
		return false
	}
	_, err := b64.DecodeString(id)
	return err == nil
}

func parseKey(keyB64 string) (*ecdsa.PublicKey, error) {
	raw, err := b64.DecodeString(keyB64)
	if err != nil {
		return nil, err
	}
	if _, err := ecdh.P256().NewPublicKey(raw); err != nil { // rejects points off the curve
		return nil, err
	}
	if len(raw) != 65 {
		return nil, fmt.Errorf("want an uncompressed point")
	}
	return &ecdsa.PublicKey{Curve: elliptic.P256(), X: new(big.Int).SetBytes(raw[1:33]), Y: new(big.Int).SetBytes(raw[33:])}, nil
}

func validKey(keyB64 string) bool { _, err := parseKey(keyB64); return err == nil }

func verifyWith(key *ecdsa.PublicKey, msg, sigB64 string) bool {
	sig, err := b64.DecodeString(sigB64)
	if err != nil || len(sig) != 64 {
		return false
	}
	h := sha256.Sum256([]byte(msg))
	return ecdsa.Verify(key, h[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:]))
}

// verify checks a signature by key over text.
func verify(key *ecdsa.PublicKey, text, sigB64 string) bool { return verifyWith(key, text, sigB64) }

func absDur(d time.Duration) time.Duration {
	if d < 0 {
		return -d
	}
	return d
}

func sprintf(format string, args ...any) string {
	if len(args) == 0 {
		return format
	}
	return fmt.Sprintf(format, args...)
}
