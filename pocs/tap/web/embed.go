// Package web embeds the Tap web app that the server serves at /.
package web

import "embed"

//go:embed index.html style.css app.js crypto.js game.js geo.js
var FS embed.FS
