package server

import (
	"bytes"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"milli/internal/api"
)

// A server error is logged with what it answered; other requests only at debug level.
func TestLogRequests(t *testing.T) {
	var buf bytes.Buffer
	for _, level := range []slog.Level{slog.LevelInfo, slog.LevelDebug} {
		buf.Reset()
		s := &Server{cfg: Config{Log: slog.New(slog.NewTextHandler(&buf, &slog.HandlerOptions{Level: level}))}}
		h := s.logRequests(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/fail" {
				writeError(w, http.StatusInternalServerError, api.CodeInternal, "write state.toml: disk full")
				return
			}
			_, _ = w.Write([]byte("ok"))
		}))
		for _, path := range []string{"/fail", "/fine"} {
			h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, path, nil))
		}
		out := buf.String()
		if !strings.Contains(out, "level=ERROR") || !strings.Contains(out, "disk full") || !strings.Contains(out, "path=/fail") {
			t.Errorf("%s: the error isn't logged:\n%s", level, out)
		}
		if fine := strings.Contains(out, "path=/fine"); fine != (level == slog.LevelDebug) {
			t.Errorf("%s: a fine request logged: %v\n%s", level, fine, out)
		}
	}
}
