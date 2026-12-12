// Package web embeds the browser app (index.html), the two-phone demo
// (demo.html) and the pilot dashboard (admin.html) that tapd serves at /.
package web

import "embed"

//go:embed index.html demo.html style.css app.js demo.js phone.js protocol.js admin.html vendor
var FS embed.FS
