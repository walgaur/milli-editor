package server

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"
	"time"

	"milli/internal/api"
	"milli/internal/auth"
	"milli/internal/settings"
)

const publicPassword = "Correct-Horse-9"

// newPublicServer is a test server in public mode with a password (no TOTP).
func newPublicServer(t *testing.T) *Server {
	t.Helper()
	s, _ := newTestServerWith(t, func(cfg *Config, store *settings.Store) {
		h, err := auth.HashPassword(publicPassword)
		if err != nil {
			t.Fatal(err)
		}
		if err := store.UpdateLogin(func(l *settings.Login) error { l.Password = h; return nil }); err != nil {
			t.Fatal(err)
		}
		sessions, err := auth.NewSessions(store, func() time.Duration { return 30 * time.Minute },
			slog.New(slog.NewTextHandler(io.Discard, nil)))
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(sessions.Close)
		cfg.Auth = sessions
	})
	return s
}

// overHTTPS is what a reverse proxy with HTTPS on this machine adds.
var overHTTPSHeaders = map[string]string{"X-Forwarded-Proto": "https"}

// signIn signs in over HTTPS and returns the session cookie.
func signIn(t *testing.T, s *Server, ip string) string {
	t.Helper()
	rec := do(t, s, req{method: "POST", path: "/api/v1/session", body: `{"password":"` + publicPassword + `"}`,
		noCookie: true, headers: map[string]string{"X-Forwarded-Proto": "https", "X-Real-IP": ip}, remoteAddr: "127.0.0.1:40000"})
	if rec.Code != http.StatusNoContent {
		t.Fatalf("sign in: %d %s", rec.Code, rec.Body)
	}
	for _, c := range rec.Result().Cookies() {
		if c.Name == api.SessionCookie {
			if !c.HttpOnly || !c.Secure || c.SameSite != http.SameSiteStrictMode || c.MaxAge != 0 || !c.Expires.IsZero() {
				t.Errorf("session cookie isn't HttpOnly, Secure, SameSite=Strict and ending with the browser: %+v", c)
			}
			return c.Value
		}
	}
	t.Fatal("no session cookie")
	return ""
}

func sessionStatus(t *testing.T, s *Server, r req) api.SessionStatus {
	t.Helper()
	r.method, r.path = "GET", "/api/v1/session"
	rec := do(t, s, r)
	var st api.SessionStatus
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &st) != nil {
		t.Fatalf("GET /session: %d %s", rec.Code, rec.Body)
	}
	return st
}

func TestPublicModeSignIn(t *testing.T) {
	s := newPublicServer(t)

	st := sessionStatus(t, s, req{noCookie: true})
	if st.Mode != api.ModePublic || st.SignedIn || st.TOTP {
		t.Fatalf("status before signing in: %+v", st)
	}
	rec := do(t, s, req{method: "POST", path: "/api/v1/session", body: `{"password":"nope"}`, noCookie: true, headers: overHTTPSHeaders})
	if rec.Code != http.StatusUnauthorized || errCode(t, rec) != api.CodeWrongSignIn || len(rec.Result().Cookies()) != 0 {
		t.Fatalf("wrong password: %d %s", rec.Code, rec.Body)
	}

	first := signIn(t, s, "203.0.113.5")
	if st := sessionStatus(t, s, req{noCookie: true, session: first, headers: overHTTPSHeaders}); !st.SignedIn || st.SignOutAfter != 30 {
		t.Fatalf("status when signed in: %+v", st)
	}

	// The API needs the session; the token (the tray, on this machine) still works.
	for _, tc := range []struct {
		name string
		r    req
		want int
	}{
		{"session", req{session: first, noCookie: true}, 200},
		{"nothing", req{noCookie: true}, 401},
		{"made-up session", req{session: "abc", noCookie: true}, 401},
		{"token, not what the tray does", req{}, 401},
		{"another domain (behind a proxy)", req{session: first, noCookie: true, host: "milli.example.com"}, 200},
	} {
		tc.r.method, tc.r.path = "GET", "/api/v1/languages"
		if rec := do(t, s, tc.r); rec.Code != tc.want {
			t.Errorf("%s: %d, want %d (%s)", tc.name, rec.Code, tc.want, rec.Body)
		} else if tc.want == 401 && errCode(t, rec) != api.CodeSignIn {
			t.Errorf("%s: code %s", tc.name, errCode(t, rec))
		}
	}

	// The token works for what the tray does, from this machine only (not through the proxy).
	// (The test server has no run list: getting past signing in shows as a 404.)
	for _, tc := range []struct {
		name    string
		r       req
		through bool
	}{
		{"tray lists the runs", req{method: "GET", path: "/api/v1/runs", remoteAddr: "127.0.0.1:5000"}, true},
		{"tray stops a run", req{method: "POST", path: "/api/v1/run/r1/stop", remoteAddr: "127.0.0.1:5000"}, true},
		{"through the proxy", req{method: "GET", path: "/api/v1/runs", remoteAddr: "127.0.0.1:5000", headers: map[string]string{"X-Forwarded-For": "203.0.113.5"}}, false},
		{"from another machine", req{method: "GET", path: "/api/v1/runs", remoteAddr: "203.0.113.5:5000"}, false},
		{"files", req{method: "GET", path: "/api/v1/fs/tree", remoteAddr: "127.0.0.1:5000"}, false},
		{"terminals", req{method: "POST", path: "/api/v1/terminals", body: "{}", remoteAddr: "127.0.0.1:5000"}, false},
	} {
		if rec := do(t, s, tc.r); (rec.Code != http.StatusUnauthorized) != tc.through {
			t.Errorf("token, %s: %d (%s)", tc.name, rec.Code, rec.Body)
		}
	}

	// The newest sign-in wins: the old browser is told where it came from.
	second := signIn(t, s, "198.51.100.7")
	if rec := do(t, s, req{method: "GET", path: "/api/v1/languages", session: first, noCookie: true}); rec.Code != 401 {
		t.Errorf("old session still works: %d", rec.Code)
	}
	if st := sessionStatus(t, s, req{noCookie: true, session: first}); st.SignedIn || st.Ended == nil ||
		st.Ended.Reason != settings.SignedOutElsewhere || st.Ended.IP != "198.51.100.7" {
		t.Errorf("old browser told %+v / %+v", st, st.Ended)
	}

	// Log out ends it; the browser is told why afterwards.
	rec = do(t, s, req{method: "DELETE", path: "/api/v1/session", session: second, noCookie: true})
	if rec.Code != http.StatusNoContent {
		t.Fatalf("log out: %d", rec.Code)
	}
	if st := sessionStatus(t, s, req{noCookie: true, session: second}); st.SignedIn || st.Ended == nil || st.Ended.Reason != settings.SignedOutLogOut {
		t.Errorf("after logging out: %+v", st)
	}
	if rec := do(t, s, req{method: "GET", path: "/api/v1/languages", session: second, noCookie: true}); rec.Code != 401 {
		t.Errorf("session works after logging out: %d", rec.Code)
	}
	if rec := do(t, s, req{method: "POST", path: "/api/v1/session/active", session: second, noCookie: true}); rec.Code != 401 {
		t.Errorf("activity after logging out: %d", rec.Code)
	}
}

func TestPublicModeRules(t *testing.T) {
	s := newPublicServer(t)

	// A link with the token doesn't sign in: it's only taken off the address.
	rec := do(t, s, req{method: "GET", path: "/?token=" + testToken, noCookie: true})
	if rec.Code != http.StatusSeeOther || rec.Header().Get("Location") != "/" || len(rec.Result().Cookies()) != 0 {
		t.Fatalf("token link: %d %q %v", rec.Code, rec.Header().Get("Location"), rec.Result().Cookies())
	}
	// Over HTTPS, browsers are told to keep to HTTPS.
	if rec := do(t, s, req{method: "GET", path: "/", headers: overHTTPSHeaders}); rec.Header().Get("Strict-Transport-Security") == "" {
		t.Error("no Strict-Transport-Security over HTTPS")
	}
	if rec := do(t, s, req{method: "GET", path: "/"}); rec.Header().Get("Strict-Transport-Security") != "" {
		t.Error("Strict-Transport-Security over plain HTTP")
	}
	// Requests from other sites are still refused.
	cookie := signIn(t, s, "203.0.113.5")
	rec = do(t, s, req{method: "POST", path: "/api/v1/run/start", body: `{}`, session: cookie, noCookie: true, origin: "https://evil.example"})
	if rec.Code != http.StatusForbidden {
		t.Errorf("cross-origin request: %d", rec.Code)
	}
	// Over HTTPS, the same address over plain HTTP is another site: it can't change things.
	for _, tc := range []struct {
		method, origin string
		want           int
	}{
		{"PUT", "http://milli.example.com", 403},
		{"PUT", "https://milli.example.com", 400}, // through to the handler (an empty body)
		{"GET", "http://milli.example.com", 200},  // reading: it can't see the answer anyway
	} {
		rec = do(t, s, req{method: tc.method, path: "/api/v1/settings", session: cookie, noCookie: true, host: "milli.example.com",
			origin: tc.origin, headers: overHTTPSHeaders})
		if rec.Code != tc.want {
			t.Errorf("%s from %s over HTTPS: %d, want %d", tc.method, tc.origin, rec.Code, tc.want)
		}
	}
	// The terminal stays off until it's allowed for remote use.
	var list api.TerminalList
	rec = do(t, s, req{method: "GET", path: "/api/v1/terminals", session: cookie, noCookie: true})
	if json.Unmarshal(rec.Body.Bytes(), &list) != nil || list.Disabled == "" {
		t.Errorf("terminal in public mode: %s", rec.Body)
	}
}

// A session that ends closes the requests running within it (its event stream).
func TestPublicModeEndsOpenStreams(t *testing.T) {
	s := newPublicServer(t)
	cookie := signIn(t, s, "203.0.113.5")
	srv := httptest.NewServer(s.handler)
	defer srv.Close()

	r, _ := http.NewRequest("GET", srv.URL+"/api/v1/events", nil)
	r.Host = host
	r.AddCookie(&http.Cookie{Name: api.SessionCookieHTTP, Value: cookie}) // this request is plain HTTP
	res, err := http.DefaultClient.Do(r)
	if err != nil || res.StatusCode != 200 {
		t.Fatalf("event stream: %v %v", err, res)
	}
	done := make(chan struct{})
	go func() { _, _ = io.Copy(io.Discard, res.Body); close(done) }()

	do(t, s, req{method: "DELETE", path: "/api/v1/session", session: cookie, noCookie: true})
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("the event stream stays open after logging out")
	}
}

func TestPrivateModeSessionStatus(t *testing.T) {
	s, _ := newTestServer(t)
	if st := sessionStatus(t, s, req{}); st.Mode != api.ModePrivate || !st.SignedIn {
		t.Errorf("with the token: %+v", st)
	}
	if st := sessionStatus(t, s, req{noCookie: true}); st.SignedIn {
		t.Errorf("without the token: %+v", st)
	}
	rec := do(t, s, req{method: "POST", path: "/api/v1/session", body: `{"password":"x"}`, headers: overHTTPSHeaders})
	if rec.Code != http.StatusBadRequest {
		t.Errorf("signing in, in private mode: %d", rec.Code)
	}
}

func TestClientIP(t *testing.T) {
	for _, tc := range []struct {
		remote  string
		headers map[string]string
		want    string
	}{
		{"203.0.113.5:1234", nil, "203.0.113.5"},
		{"203.0.113.5:1234", map[string]string{"X-Real-IP": "10.0.0.1"}, "203.0.113.5"}, // made up: not from a proxy here
		{"127.0.0.1:1234", map[string]string{"X-Real-IP": "198.51.100.7"}, "198.51.100.7"},
		{"127.0.0.1:1234", map[string]string{"X-Forwarded-For": "10.1.1.1, 198.51.100.8"}, "198.51.100.8"},
		// Caddy passes a made-up X-Real-IP on, and adds the real address to X-Forwarded-For.
		{"127.0.0.1:1234", map[string]string{"X-Real-IP": "1.1.1.1", "X-Forwarded-For": "198.51.100.9"}, "198.51.100.9"},
		{"[::1]:1234", nil, "::1"},
	} {
		r := httptest.NewRequest("GET", "/", nil)
		r.RemoteAddr = tc.remote
		for k, v := range tc.headers {
			r.Header.Set(k, v)
		}
		if got := clientIP(r); got != tc.want {
			t.Errorf("clientIP(%s, %v) = %s, want %s", tc.remote, tc.headers, got, tc.want)
		}
	}
}

// Every API route refuses a request that isn't signed in: in public mode without the
// session, in private mode without the token. The routes are read from routes.go itself,
// so a route added later is checked too.
func TestEveryRouteNeedsSignIn(t *testing.T) {
	src, err := os.ReadFile("routes.go")
	if err != nil {
		t.Fatal(err)
	}
	found := regexp.MustCompile(`route\("([A-Z]+) (/[^"]*)"`).FindAllStringSubmatch(string(src), -1)
	if len(found) < 30 {
		t.Fatalf("found only %d routes in routes.go: has the way routes are written changed?", len(found))
	}
	params := regexp.MustCompile(`\{[^}]+\}`)
	public := newPublicServer(t)
	private, _ := newTestServer(t)
	for _, m := range found {
		method, path := m[1], "/api/v1"+params.ReplaceAllString(m[2], "x1")
		for _, tc := range []struct {
			mode string
			s    *Server
			r    req
		}{
			{"public, nothing", public, req{noCookie: true}},
			{"public, a made-up session", public, req{noCookie: true, session: "0123456789abcdef"}},
			{"public, a wrong token", public, req{cookie: "nope"}},
			{"private, nothing", private, req{noCookie: true}},
			{"private, a wrong token", private, req{cookie: "nope"}},
		} {
			tc.r.method, tc.r.path, tc.r.body = method, path, "{}"
			if rec := do(t, tc.s, tc.r); rec.Code != http.StatusUnauthorized {
				t.Errorf("%s %s (%s): %d, want 401", method, path, tc.mode, rec.Code)
			}
		}
	}
}

// A login.toml Milli can't read (a hand edit gone wrong) isn't quoted to whoever is at the
// sign-in page: the message could hold the TOTP key.
func TestSignInDoesNotQuoteLoginFile(t *testing.T) {
	var dir string
	s, _ := newTestServerWith(t, func(cfg *Config, store *settings.Store) {
		sessions, err := auth.NewSessions(store, func() time.Duration { return 30 * time.Minute },
			slog.New(slog.NewTextHandler(io.Discard, nil)))
		if err != nil {
			t.Fatal(err)
		}
		cfg.Auth = sessions
		dir = store.Dir()
	})
	if err := os.WriteFile(dir+"/login.toml", []byte("[totp]\nsecret = JBSWY3DPEHPK3PXP\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	rec := do(t, s, req{method: "POST", path: "/api/v1/session", body: `{"password":"x"}`, noCookie: true, headers: overHTTPSHeaders})
	if rec.Code != http.StatusInternalServerError || strings.Contains(rec.Body.String(), "JBSW") || strings.Contains(rec.Body.String(), "login.toml") {
		t.Errorf("sign-in with a broken login.toml: %d %s", rec.Code, rec.Body)
	}
}

// HTTPS is up to whoever runs Milli: signing in works over plain HTTP too, with a cookie
// that isn't HTTPS-only. Over HTTPS only the __Host- cookie counts, which nothing else can
// have set.
func TestPublicModeOverPlainHTTP(t *testing.T) {
	s := newPublicServer(t)
	rec := do(t, s, req{method: "POST", path: "/api/v1/session", body: `{"password":"` + publicPassword + `"}`, noCookie: true})
	if rec.Code != http.StatusNoContent {
		t.Fatalf("sign in over HTTP: %d %s", rec.Code, rec.Body)
	}
	cookies := rec.Result().Cookies()
	if len(cookies) != 1 || cookies[0].Name != api.SessionCookieHTTP || cookies[0].Secure || !cookies[0].HttpOnly {
		t.Fatalf("cookie over HTTP: %+v", cookies)
	}
	if rec := do(t, s, req{method: "GET", path: "/", headers: map[string]string{}}); rec.Header().Get("Strict-Transport-Security") != "" {
		t.Error("Strict-Transport-Security over plain HTTP")
	}
	plain := cookies[0].Value
	if rec := do(t, s, req{method: "GET", path: "/api/v1/languages", session: plain, noCookie: true}); rec.Code != 200 {
		t.Errorf("API over HTTP with the session: %d", rec.Code)
	}
	// The plain-HTTP cookie doesn't count over HTTPS (only the __Host- one does).
	r := httptest.NewRequest("GET", "/api/v1/languages", nil)
	r.Host = host
	r.Header.Set("X-Forwarded-Proto", "https")
	r.AddCookie(&http.Cookie{Name: api.SessionCookieHTTP, Value: plain})
	rec = httptest.NewRecorder()
	s.handler.ServeHTTP(rec, r)
	if rec.Code != http.StatusUnauthorized {
		t.Errorf("plain-HTTP cookie over HTTPS: %d", rec.Code)
	}
}
