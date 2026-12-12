// Command tapd runs the Tap API and serves the app at / and the two-phone
// demo at /demo.html.
//
//	go run ./backend/cmd/tapd -dev                       # in-memory, http://localhost:8080
//	DATABASE_URL=postgres://… go run ./backend/cmd/tapd  # the receipt key is created in the database on first start
package main

import (
	"flag"
	"log"
	"os"

	"github.com/rohithIlluri/POC-S/pocs/tap/backend/app"
)

func main() {
	addr := flag.String("addr", app.EnvOr("ADDR", ":"+app.EnvOr("PORT", "8080")), "listen address")
	dev := flag.Bool("dev", false, "dev mode: print a generated admin token for /admin.html")
	dbURL := flag.String("db", os.Getenv("DATABASE_URL"), "Postgres URL (empty: in-memory store)")
	gen := flag.Bool("gen-secrets", false, "print a fresh TAP_RECEIPT_KEY as a shell export, then exit")
	flag.Parse()
	if *gen {
		if err := app.GenSecrets(); err != nil {
			log.Fatal(err)
		}
		return
	}
	if err := app.Run(app.Options{Addr: *addr, Dev: *dev, DBURL: *dbURL}); err != nil {
		log.Fatal(err)
	}
}
