// Command tapd runs Tap: the switchboard API and the web app at /.
//
//	go run ./backend/cmd/tapd                             # in-memory, http://localhost:8080
//	DATABASE_URL=postgres://… go run ./backend/cmd/tapd   # shared by several instances
package main

import (
	"flag"
	"log"
	"os"

	"github.com/rohithIlluri/POC-S/pocs/tap/backend/app"
)

func main() {
	addr := flag.String("addr", app.EnvOr("ADDR", ":"+app.EnvOr("PORT", "8080")), "listen address")
	dbURL := flag.String("db", os.Getenv("DATABASE_URL"), "Postgres URL (empty: in-memory store)")
	flag.Bool("dev", false, "ignored; kept so older run commands still work")
	flag.Parse()
	if err := app.Run(app.Options{Addr: *addr, DBURL: *dbURL, TrustProxy: os.Getenv("TAP_TRUST_PROXY") == "1"}); err != nil {
		log.Fatal(err)
	}
}
