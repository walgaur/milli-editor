package webui

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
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

	// Hashed assets are cached for good; other files are served as they are.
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
