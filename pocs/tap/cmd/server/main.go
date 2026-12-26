// Command server is Tap's entry point on Vercel: the Go preset builds
// cmd/server/main.go and sets PORT. DATABASE_URL (or POSTGRES_URL), which
// Vercel's Neon integration sets, lets every instance share the switchboard.
package main

import (
	"log"

	"github.com/rohithIlluri/POC-S/pocs/tap/backend/app"
)

func main() {
	db := app.EnvOr("DATABASE_URL", app.EnvOr("POSTGRES_URL", ""))
	if err := app.Run(app.Options{Addr: ":" + app.EnvOr("PORT", "3000"), DBURL: db, TrustProxy: true}); err != nil {
		log.Fatal(err)
	}
}
