// Package web embeds the Tap web app that the server serves at /.
package web

import "embed"

//go:embed index.html style.css app.js sw.js crypto.js game.js career.js media.js geo.js critter.js world.js arena.js arena-sim.js fx.js lilita.woff2 lilita-LICENSE.txt manifest.json icon.svg icon-192.png icon-512.png apple-touch-icon.png safety.html rules.html terms.html privacy.html legal.css
var FS embed.FS
