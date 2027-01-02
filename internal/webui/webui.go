// Package webui serves the frontend: from a folder on disk when configured (development,
// distro packaging such as /usr/share/milli), otherwise from the copy embedded in the binary.
//
// `make web` stores the page's files gzipped (name.gz, see scripts/compress-page.sh), which
// keeps the binary small: they're sent as they are to browsers that accept gzip (all do),
// and unpacked on the way for anything that doesn't. Plain files are served as they are.
package webui

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"os"
	"path"
	"strings"
	"time"

	"milli/web"
)

// New returns a handler serving the frontend. dir == "" uses the embedded copy.
func New(dir string) (http.Handler, error) {
	if dir != "" {
		info, err := os.Stat(dir)
		if err != nil {
			return nil, fmt.Errorf("web dir: %w", err)
		}
		if !info.IsDir() {
			return nil, fmt.Errorf("web dir %s is not a directory", dir)
		}
		// A folder on disk may be rebuilt while Milli runs: index.html is read each time.
		return &handler{fsys: os.DirFS(dir)}, nil
	}
	sub, err := fs.Sub(web.Dist, "dist")
	if err != nil {
		return nil, fmt.Errorf("embedded web assets: %w", err)
	}
	h := &handler{fsys: sub}
	// The embedded copy never changes: read index.html once.
	data, etag, err := h.readIndex()
	if err != nil {
		return nil, err
	}
	h.index = func() ([]byte, string, error) { return data, etag, nil }
	return h, nil
}

type handler struct {
	fsys fs.FS
	// index returns index.html and its ETag; nil reads it from fsys each time.
	index func() ([]byte, string, error)
}

func (h *handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	name := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	if name != "" && name != "index.html" {
		if h.serveFile(w, r, name) {
			return
		}
		if path.Ext(name) != "" { // a missing file, not one of the page's routes
			http.NotFound(w, r)
			return
		}
	}
	h.serveIndex(w, r)
}

// serveFile serves one of the page's files, plain or gzipped (name.gz); false when there's
// neither.
func (h *handler) serveFile(w http.ResponseWriter, r *http.Request, name string) bool {
	cache := func() {
		switch {
		case strings.HasPrefix(name, "assets/"): // content-hashed by Vite: never changes
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		case strings.HasPrefix(name, "excalidraw/fonts/"): // the board's; some have plain names
			w.Header().Set("Cache-Control", "public, max-age=604800")
		}
	}
	if info, err := fs.Stat(h.fsys, name); err == nil && !info.IsDir() {
		cache()
		http.ServeFileFS(w, r, h.fsys, name)
		return true
	}
	f, err := h.fsys.Open(name + ".gz")
	if err != nil {
		return false
	}
	defer f.Close()
	if info, err := f.Stat(); err != nil || info.IsDir() {
		return false
	}
	cache()
	w.Header().Set("Vary", "Accept-Encoding")
	w.Header().Set("Content-Type", contentType(name))
	if acceptsGzip(r) {
		if rs, ok := f.(io.ReadSeeker); ok {
			w.Header().Set("Content-Encoding", "gzip")
			http.ServeContent(w, r, name, time.Time{}, rs)
			return true
		}
	}
	zr, err := gzip.NewReader(f)
	if err != nil {
		http.Error(w, "cannot read "+name, http.StatusInternalServerError)
		return true
	}
	defer zr.Close()
	if r.Method != http.MethodHead {
		_, _ = io.Copy(w, zr)
	}
	return true
}

// contentType is a file's type by its name (the .gz it's stored as says nothing).
func contentType(name string) string {
	switch ext := path.Ext(name); ext {
	case ".md":
		return "text/markdown; charset=utf-8"
	case ".webmanifest": // not in every system's MIME list
		return "application/manifest+json"
	default:
		if t := mime.TypeByExtension(ext); t != "" {
			return t
		}
		return "application/octet-stream"
	}
}

// acceptsGzip reports whether a request's Accept-Encoding takes gzip (q=0 refuses it).
func acceptsGzip(r *http.Request) bool {
	for part := range strings.SplitSeq(r.Header.Get("Accept-Encoding"), ",") {
		coding, params, _ := strings.Cut(strings.TrimSpace(part), ";")
		if !strings.EqualFold(coding, "gzip") && coding != "*" {
			continue
		}
		q := strings.ReplaceAll(strings.TrimSpace(params), " ", "")
		return q != "q=0" && q != "q=0.0" && q != "q=0.00" && q != "q=0.000"
	}
	return false
}

// serveIndex serves index.html for the page and its routes. Browsers check with the ETag
// before using their copy (no-cache), so a new Milli is picked up on the next load.
func (h *handler) serveIndex(w http.ResponseWriter, r *http.Request) {
	read := h.index
	if read == nil {
		read = h.readIndex
	}
	data, etag, err := read()
	if err != nil {
		http.Error(w, "cannot read index.html", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("ETag", etag)
	http.ServeContent(w, r, "index.html", time.Time{}, bytes.NewReader(data))
}

// readIndex reads index.html (a placeholder page when the frontend hasn't been built).
func (h *handler) readIndex() ([]byte, string, error) {
	data, err := fs.ReadFile(h.fsys, "index.html")
	if errors.Is(err, fs.ErrNotExist) {
		data = []byte(placeholder)
	} else if err != nil {
		return nil, "", err
	}
	sum := sha256.Sum256(data)
	return data, `"` + hex.EncodeToString(sum[:8]) + `"`, nil
}

const placeholder = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>milli</title>
<style>body{font:15px system-ui,sans-serif;display:grid;place-items:center;height:100vh;margin:0;background:#1e1e1e;color:#ddd}code{background:#333;padding:2px 6px;border-radius:4px}</style>
</head><body><div><h1>milli</h1><p>The frontend has not been built. Run <code>make build</code>.</p></div></body></html>
`
