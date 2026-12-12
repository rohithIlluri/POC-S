// Command tapd runs the Tap API and serves the app at / and the two-phone
// demo at /demo.html.
//
//	go run ./backend/cmd/tapd -dev                       # in-memory, http://localhost:8080
//	DATABASE_URL=postgres://… go run ./backend/cmd/tapd  # secrets are created in the database on first start
//
// Sign-in codes go out by SMS when TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and
// TWILIO_FROM are set; -dev (or -preview without Twilio) shows them instead.
package main

import (
	"flag"
	"log"
	"os"

	"github.com/rohithIlluri/POC-S/pocs/tap/backend/app"
)

func main() {
	addr := flag.String("addr", app.EnvOr("ADDR", ":"+app.EnvOr("PORT", "8080")), "listen address")
	dev := flag.Bool("dev", false, "dev mode: return sign-in codes in responses instead of sending SMS")
	preview := flag.Bool("preview", false, "show sign-in codes in the app while no SMS provider is configured")
	dbURL := flag.String("db", os.Getenv("DATABASE_URL"), "Postgres URL (empty: in-memory store)")
	gen := flag.Bool("gen-secrets", false, "print a fresh TAP_PHONE_SALT and TAP_RECEIPT_KEY as shell exports, then exit")
	flag.Parse()
	if *gen {
		if err := app.GenSecrets(); err != nil {
			log.Fatal(err)
		}
		return
	}
	if err := app.Run(app.Options{Addr: *addr, DevOTP: *dev, Preview: *preview, DBURL: *dbURL}); err != nil {
		log.Fatal(err)
	}
}
