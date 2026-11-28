// Package web embeds the built frontend (web/dist) into the milli binary.
package web

import "embed"

// Dist holds the Vite build output. Run `make build` to populate it; with only the
// placeholder present, milli serves a minimal "frontend not built" page.
//
//go:embed all:dist
var Dist embed.FS
