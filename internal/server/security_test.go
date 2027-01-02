package server

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"milli/internal/address"
	"milli/internal/api"
)

func TestSecurityMiddleware(t *testing.T) {
	s, _ := newTestServer(t)
	tests := []struct {
		name     string
		r        req
		status   int
		wantCode api.ErrorCode
	}{
		{"api with cookie", req{method: "GET", path: "/api/v1/languages"}, 200, ""},
		{"127.0.0.1 host", req{method: "GET", path: "/api/v1/languages", host: "127.0.0.1:7070"}, 200, ""},
		{"api without cookie", req{method: "GET", path: "/api/v1/languages", noCookie: true}, 401, api.CodeSignIn},
		{"api wrong cookie", req{method: "GET", path: "/api/v1/languages", session: "nope"}, 401, api.CodeSignIn},
		{"api with the token", req{method: "GET", path: "/api/v1/languages", noCookie: true, token: testToken}, 401, api.CodeSignIn},
		{"rebinding host", req{method: "GET", path: "/api/v1/languages", host: "evil.example:7070"}, 403, api.CodeForbidden},
		{"rebinding host, signing in", req{method: "POST", path: "/api/v1/session", body: `{"password":""}`, noCookie: true, host: "evil.example:7070"}, 403, api.CodeForbidden},
		{"another port", req{method: "GET", path: "/api/v1/languages", host: "localhost:9999"}, 200, ""},
		{"an IP address", req{method: "GET", path: "/api/v1/languages", host: "192.168.1.20:7070"}, 200, ""},
		{"same origin", req{method: "GET", path: "/api/v1/languages", origin: "http://localhost:7070"}, 200, ""},
		{"cross origin", req{method: "POST", path: "/api/v1/run/start", origin: "http://evil.example", body: `{}`}, 403, api.CodeForbidden},
		{"null origin", req{method: "GET", path: "/api/v1/languages", origin: "null"}, 403, api.CodeForbidden},
		{"ui without cookie", req{method: "GET", path: "/", noCookie: true}, 200, ""},
		{"unknown api route", req{method: "GET", path: "/api/v1/nope"}, 404, api.CodeNotFound},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			rec := do(t, s, tt.r)
			if rec.Code != tt.status {
				t.Fatalf("status = %d, want %d; body %s", rec.Code, tt.status, rec.Body)
			}
			if tt.wantCode != "" {
				if got := errCode(t, rec); got != tt.wantCode {
					t.Fatalf("code = %q, want %q", got, tt.wantCode)
				}
			}
		})
	}
}

// newServerWith is newTestServer with a public URL ("" = none).
func newServerWith(t *testing.T, public string) *Server {
	t.Helper()
	s, _ := newTestServer(t)
	cfg := s.cfg
	u, err := address.ParsePublicURL(public)
	if err != nil {
		t.Fatal(err)
	}
	cfg.PublicURL = u
	return New(cfg)
}

func TestRemoteAccess(t *testing.T) {
	exposed := newServerWith(t, "")
	proxied := newServerWith(t, "https://milli.example.com")
	withPassword := newPasswordServer(t)
	signedIn := signIn(t, withPassword, "203.0.113.5")
	tests := []struct {
		name   string
		s      *Server
		r      req
		status int
	}{
		// Listening on every interface, no password: by IP address only (a domain could be
		// someone else's name for this machine: DNS rebinding).
		{"exposed: public IP", exposed, req{method: "GET", path: "/api/v1/languages", host: "203.0.113.5:7070"}, 200},
		{"exposed: domain", exposed, req{method: "GET", path: "/api/v1/languages", host: "milli.example.com:7070"}, 403},
		{"exposed: same-origin POST", exposed, req{method: "POST", path: "/api/v1/run/start", host: "203.0.113.5:7070",
			origin: "http://203.0.113.5:7070", body: `{"client":"c1"}`}, 202},
		{"exposed: cross-origin POST", exposed, req{method: "POST", path: "/api/v1/run/start", host: "203.0.113.5:7070",
			origin: "http://evil.example", body: `{}`}, 403},
		{"exposed: no session", exposed, req{method: "GET", path: "/api/v1/languages", host: "203.0.113.5:7070", noCookie: true}, 401},

		// A domain (behind a reverse proxy) needs a password: with none, nothing is answered,
		// not even on this machine.
		{"proxy, no password: its domain", proxied, req{method: "GET", path: "/api/v1/languages", host: "milli.example.com",
			origin: "https://milli.example.com"}, 403},
		{"proxy, no password: Host rewritten", proxied, req{method: "GET", path: "/api/v1/languages", host: "127.0.0.1:7070",
			origin: "https://milli.example.com"}, 403},
		{"proxy, no password: locally", proxied, req{method: "GET", path: "/api/v1/languages"}, 403},

		// With a password, any domain: the session guards everything.
		{"password: any domain", withPassword, req{method: "GET", path: "/api/v1/languages", host: "milli.example.com",
			session: signedIn, headers: overHTTPSHeaders}, 200},
		{"password: cross origin", withPassword, req{method: "POST", path: "/api/v1/run/start", host: "milli.example.com",
			origin: "https://evil.example", session: signedIn, headers: overHTTPSHeaders, body: `{}`}, 403},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if rec := do(t, tt.s, tt.r); rec.Code != tt.status {
				t.Fatalf("status = %d, want %d; body %s", rec.Code, tt.status, rec.Body)
			}
		})
	}
}

func TestRequestBodies(t *testing.T) {
	s, _ := newTestServer(t)
	big := `{"path":"` + strings.Repeat("x", maxSmallBody) + `"}`
	if rec := do(t, s, req{method: "POST", path: "/api/v1/fs/dir", body: big}); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("too large: %d %s", rec.Code, rec.Body)
	}
	if rec := do(t, s, req{method: "POST", path: "/api/v1/fs/dir", body: `{"path":"a"}{"path":"b"}`}); rec.Code != http.StatusBadRequest {
		t.Fatalf("two values: %d %s", rec.Code, rec.Body)
	}
}

func TestSecurityHeadersAndPort80(t *testing.T) {
	s, _ := newTestServer(t)
	rec := do(t, s, req{method: "GET", path: "/api/v1/languages"})
	for _, h := range []string{"X-Content-Type-Options", "X-Frame-Options", "Referrer-Policy", "Content-Security-Policy"} {
		if rec.Header().Get(h) == "" {
			t.Errorf("no %s header", h)
		}
	}
	if rec := do(t, s, req{method: "GET", path: "/api/v1/languages", host: "localhost"}); rec.Code != http.StatusOK {
		t.Fatalf("a Host without the port: %d", rec.Code)
	}
}

// Every API error is JSON: a path with another method is a 405 naming the allowed ones,
// an unknown path a 404.
func TestWrongMethodAndPath(t *testing.T) {
	s, _ := newTestServer(t)
	for _, c := range []struct {
		method, path string
		status       int
		code         api.ErrorCode
		allow        string
	}{
		{"DELETE", "/api/v1/languages", 405, "method_not_allowed", "GET, HEAD"},
		{"GET", "/api/v1/fs/file", 200, "", ""},
		{"PATCH", "/api/v1/fs/file", 405, "method_not_allowed", "GET, HEAD, POST, PUT"},
		{"GET", "/api/v1/run/x/stop", 405, "method_not_allowed", "POST"},
		{"GET", "/api/v1/nope", 404, "not_found", ""},
	} {
		rec := do(t, s, req{method: c.method, path: c.path})
		if c.status == 200 {
			if rec.Code == 405 || rec.Code == 404 && strings.Contains(rec.Body.String(), "no such endpoint") {
				t.Errorf("%s %s: %d %s", c.method, c.path, rec.Code, rec.Body)
			}
			continue
		}
		var body api.ErrorBody
		if rec.Code != c.status || json.Unmarshal(rec.Body.Bytes(), &body) != nil || body.Error.Code != c.code ||
			rec.Header().Get("Allow") != c.allow || !strings.HasPrefix(rec.Header().Get("Content-Type"), "application/json") {
			t.Errorf("%s %s: %d allow=%q %s", c.method, c.path, rec.Code, rec.Header().Get("Allow"), rec.Body)
		}
	}
}
