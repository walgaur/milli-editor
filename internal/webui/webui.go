// Package webui serves the frontend: from a folder on disk when configured (development,
// distro packaging such as /usr/share/milli), otherwise from the copy embedded in the binary.
package webui

import (
	"bytes"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path"
	"strings"
	"time"

	"milli/web"
)

// New returns a handler serving the frontend. dir == "" uses the embedded copy.
func New(dir string) (http.Handler, error) {
	var fsys fs.FS
	if dir != "" {
		info, err := os.Stat(dir)
		if err != nil {
			return nil, fmt.Errorf("web dir: %w", err)
		}
		if !info.IsDir() {
			return nil, fmt.Errorf("web dir %s is not a directory", dir)
		}
		fsys = os.DirFS(dir)
	} else {
		sub, err := fs.Sub(web.Dist, "dist")
		if err != nil {
			return nil, fmt.Errorf("embedded web assets: %w", err)
		}
		fsys = sub
	}
	return &handler{fsys: fsys}, nil
}

type handler struct {
	fsys fs.FS
}

func (h *handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	name := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	if name != "" && name != "index.html" {
		if info, err := fs.Stat(h.fsys, name); err == nil && !info.IsDir() {
			if strings.HasPrefix(name, "assets/") { // content-hashed by Vite
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			}
			http.ServeFileFS(w, r, h.fsys, name)
			return
		}
		if path.Ext(name) != "" {
			http.NotFound(w, r)
			return
		}
	}
	h.serveIndex(w, r)
}

// serveIndex serves index.html for the app's routes (SPA fallback).
func (h *handler) serveIndex(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-cache")
	data, err := fs.ReadFile(h.fsys, "index.html")
	if errors.Is(err, fs.ErrNotExist) {
		data = []byte(placeholder)
	} else if err != nil {
		http.Error(w, "cannot read index.html", http.StatusInternalServerError)
		return
	}
	http.ServeContent(w, r, "index.html", time.Time{}, bytes.NewReader(data))
}

const placeholder = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>milli</title>
<style>body{font:15px system-ui,sans-serif;display:grid;place-items:center;height:100vh;margin:0;background:#1e1e1e;color:#ddd}code{background:#333;padding:2px 6px;border-radius:4px}</style>
</head><body><div><h1>milli</h1><p>The frontend has not been built. Run <code>make build</code>.</p></div></body></html>
`
