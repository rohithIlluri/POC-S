// Command server is Tap's entry point on Vercel: the Go preset builds
// cmd/server/main.go and sets PORT. Configure it with environment variables:
//
//	DATABASE_URL (or POSTGRES_URL)  Postgres; Vercel's Neon integration sets it
//	TAP_ADMIN_TOKEN                  optional; turns on /admin.html
//	TAP_RECEIPT_KEY                  optional; created in the database otherwise
package main

import (
	"log"

	"github.com/rohithIlluri/POC-S/pocs/tap/backend/app"
)

func main() {
	db := app.EnvOr("DATABASE_URL", app.EnvOr("POSTGRES_URL", ""))
	if err := app.Run(app.Options{Addr: ":" + app.EnvOr("PORT", "3000"), DBURL: db}); err != nil {
		log.Fatal(err)
	}
}
