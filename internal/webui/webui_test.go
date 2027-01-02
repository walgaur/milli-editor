package webui

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

func get(t *testing.T, h http.Handler, method, path string, header map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(method, path, nil)
	for k, v := range header {
		r.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, r)
	return rec
}

func TestServesFolder(t *testing.T) {
	dir := t.TempDir()
	write := func(name, data string) {
		t.Helper()
		p := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(data), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("index.html", "<p>one</p>")
	write("assets/app-1234.js", "js")
	write("logo.svg", "<svg/>")
	write("excalidraw/fonts/Virgil/Virgil-Regular.woff2", "font")
	h, err := New(dir)
	if err != nil {
		t.Fatal(err)
	}

	// The page's routes get index.html, which browsers revalidate by its ETag.
	rec := get(t, h, "GET", "/some/route", nil)
	etag := rec.Header().Get("ETag")
	if rec.Code != 200 || rec.Body.String() != "<p>one</p>" || etag == "" || rec.Header().Get("Cache-Control") != "no-cache" {
		t.Fatalf("index: %d %q etag %q cache %q", rec.Code, rec.Body, etag, rec.Header().Get("Cache-Control"))
	}
	if rec := get(t, h, "GET", "/", map[string]string{"If-None-Match": etag}); rec.Code != http.StatusNotModified {
		t.Fatalf("revalidate: %d", rec.Code)
	}
	// A rebuilt folder is picked up.
	write("index.html", "<p>two</p>")
	if rec := get(t, h, "GET", "/", map[string]string{"If-None-Match": etag}); rec.Code != 200 || rec.Body.String() != "<p>two</p>" {
		t.Fatalf("after a rebuild: %d %q", rec.Code, rec.Body)
	}

	// Hashed assets are cached for good, the board's fonts for a while (an upgrade may change
	// one under the same name); other files are served as they are.
	if rec := get(t, h, "GET", "/excalidraw/fonts/Virgil/Virgil-Regular.woff2", nil); rec.Code != 200 || rec.Header().Get("Cache-Control") != "public, max-age=604800" {
		t.Fatalf("font: %d %q", rec.Code, rec.Header().Get("Cache-Control"))
	}
	if rec := get(t, h, "GET", "/assets/app-1234.js", nil); rec.Code != 200 || !strings.Contains(rec.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("asset: %d %q", rec.Code, rec.Header().Get("Cache-Control"))
	}
	if rec := get(t, h, "GET", "/logo.svg", nil); rec.Code != 200 || rec.Body.String() != "<svg/>" {
		t.Fatalf("file: %d", rec.Code)
	}
	// A missing file is a 404, not the page; other methods are refused.
	if rec := get(t, h, "GET", "/missing.js", nil); rec.Code != 404 {
		t.Fatalf("missing: %d", rec.Code)
	}
	if rec := get(t, h, "POST", "/", nil); rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST: %d", rec.Code)
	}
}

func TestPlaceholderAndEmbedded(t *testing.T) {
	h, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if rec := get(t, h, "GET", "/", nil); rec.Code != 200 || !strings.Contains(rec.Body.String(), "make build") {
		t.Fatalf("placeholder: %d %q", rec.Code, rec.Body)
	}
	if _, err := New(filepath.Join(t.TempDir(), "nope")); err == nil {
		t.Fatal("a missing folder was accepted")
	}
	emb, err := New("")
	if err != nil {
		t.Fatal(err)
	}
	if rec := get(t, emb, "GET", "/", nil); rec.Code != 200 || rec.Header().Get("ETag") == "" {
		t.Fatalf("embedded: %d", rec.Code)
	}
}

// Files stored gzipped (make web) go out as they are to browsers that accept gzip, with
// the type of the file they hold, and are unpacked for anything that doesn't.
func TestServesGzippedFiles(t *testing.T) {
	gz := func(s string) []byte {
		var b bytes.Buffer
		zw := gzip.NewWriter(&b)
		_, _ = zw.Write([]byte(s))
		_ = zw.Close()
		return b.Bytes()
	}
	h := &handler{fsys: fstest.MapFS{
		"index.html":              {Data: []byte("<p>page</p>")},
		"assets/app-1234.js.gz":   {Data: gz("console.log(1)")},
		"assets/onig-99.wasm.gz":  {Data: gz("\x00asm")},
		"LICENSES.md.gz":          {Data: gz("# Licenses")},
		"manifest.webmanifest.gz": {Data: gz(`{"name":"Milli"}`)},
	}}

	rec := get(t, h, "GET", "/assets/app-1234.js", map[string]string{"Accept-Encoding": "gzip, deflate, br"})
	if rec.Code != 200 || rec.Header().Get("Content-Encoding") != "gzip" || !strings.HasPrefix(rec.Header().Get("Content-Type"), "text/javascript") ||
		rec.Header().Get("Vary") != "Accept-Encoding" || !strings.Contains(rec.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("gzip: %d %v", rec.Code, rec.Header())
	}
	zr, err := gzip.NewReader(rec.Body)
	if err != nil {
		t.Fatal(err)
	}
	if body, _ := io.ReadAll(zr); string(body) != "console.log(1)" {
		t.Errorf("gzip body: %q", body)
	}

	for name, accept := range map[string]string{"no Accept-Encoding": "", "gzip refused": "gzip;q=0, identity"} {
		rec = get(t, h, "GET", "/assets/app-1234.js", map[string]string{"Accept-Encoding": accept})
		if rec.Code != 200 || rec.Header().Get("Content-Encoding") != "" || rec.Body.String() != "console.log(1)" {
			t.Errorf("%s: %d %v %q", name, rec.Code, rec.Header(), rec.Body.String())
		}
	}
	if ct := get(t, h, "GET", "/assets/onig-99.wasm", nil).Header().Get("Content-Type"); ct != "application/wasm" {
		t.Errorf("wasm type: %q", ct)
	}
	if rec := get(t, h, "GET", "/LICENSES.md", nil); rec.Body.String() != "# Licenses" || !strings.HasPrefix(rec.Header().Get("Content-Type"), "text/markdown") {
		t.Errorf("markdown: %v %q", rec.Header(), rec.Body.String())
	}
	// The manifest that makes the page installable as an app: browsers want its own type.
	if ct := get(t, h, "GET", "/manifest.webmanifest", nil).Header().Get("Content-Type"); ct != "application/manifest+json" {
		t.Errorf("manifest type: %q", ct)
	}
	if rec := get(t, h, "GET", "/assets/missing.js", map[string]string{"Accept-Encoding": "gzip"}); rec.Code != 404 {
		t.Errorf("missing: %d", rec.Code)
	}
	if rec := get(t, h, "HEAD", "/assets/app-1234.js", nil); rec.Code != 200 || rec.Body.Len() != 0 {
		t.Errorf("HEAD: %d %q", rec.Code, rec.Body.String())
	}
}
