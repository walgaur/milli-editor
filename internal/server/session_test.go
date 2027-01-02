package server

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"regexp"
	"strings"
	"testing"
	"time"

	"milli/internal/address"
	"milli/internal/api"
	"milli/internal/auth"
	"milli/internal/settings"
)

const testPassword = "Correct-Horse-9"

// newPasswordServer is a test server with a password; nobody is signed in.
func newPasswordServer(t *testing.T) *Server {
	t.Helper()
	s, _ := newTestServerWith(t, func(cfg *Config, store *settings.Store) {
		h, err := auth.HashPassword(testPassword)
		if err != nil {
			t.Fatal(err)
		}
		if err := store.UpdateLogin(func(l *settings.Login) error { l.Password, l.NoPassword = h, false; return nil }); err != nil {
			t.Fatal(err)
		}
	})
	return s
}

// overHTTPSHeaders is what a reverse proxy with HTTPS on this machine adds.
var overHTTPSHeaders = map[string]string{"X-Forwarded-Proto": "https"}

// signInAs posts the password over HTTPS (through a proxy, from ip) and returns the answer.
func signInAs(t *testing.T, s *Server, ip string) *httptest.ResponseRecorder {
	t.Helper()
	return do(t, s, req{method: "POST", path: "/api/v1/session", body: `{"password":"` + testPassword + `"}`,
		noCookie: true, headers: map[string]string{"X-Forwarded-Proto": "https", "X-Real-IP": ip}})
}

// sessionFrom checks a signed-in answer and returns its session cookie.
func sessionFrom(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	var res api.SignInResult
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &res) != nil || !res.SignedIn {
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

// signIn signs in over HTTPS where nobody else is signed in, and returns the session.
func signIn(t *testing.T, s *Server, ip string) string {
	t.Helper()
	return sessionFrom(t, signInAs(t, s, ip))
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

func TestSignInWithPassword(t *testing.T) {
	s := newPasswordServer(t)

	st := sessionStatus(t, s, req{noCookie: true})
	if st.SignedIn || !st.Password {
		t.Fatalf("status before signing in: %+v", st)
	}
	rec := do(t, s, req{method: "POST", path: "/api/v1/session", body: `{"password":"nope"}`, noCookie: true, headers: overHTTPSHeaders})
	if rec.Code != http.StatusUnauthorized || errCode(t, rec) != api.CodeWrongSignIn || len(rec.Result().Cookies()) != 0 {
		t.Fatalf("wrong password: %d %s", rec.Code, rec.Body)
	}
	rec = do(t, s, req{method: "POST", path: "/api/v1/session", body: `{"password":""}`, noCookie: true, headers: overHTTPSHeaders})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("no password typed: %d %s", rec.Code, rec.Body)
	}

	first := signIn(t, s, "203.0.113.5")
	if st := sessionStatus(t, s, req{session: first, headers: overHTTPSHeaders}); !st.SignedIn || st.SignOutAfter != 30 {
		t.Fatalf("status when signed in: %+v", st)
	}

	// The API needs the session; the token (the tray, on this machine) still works.
	for _, tc := range []struct {
		name string
		r    req
		want int
	}{
		{"session", req{session: first}, 200},
		{"nothing", req{noCookie: true}, 401},
		{"made-up session", req{session: "abc"}, 401},
		{"token, not what the tray does", req{noCookie: true, token: testToken}, 401},
		{"another domain (behind a proxy)", req{session: first, host: "milli.example.com"}, 200},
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
		{"tray lists the runs", req{method: "GET", path: "/api/v1/runs"}, true},
		{"tray stops a run", req{method: "POST", path: "/api/v1/run/r1/stop"}, true},
		{"through the proxy", req{method: "GET", path: "/api/v1/runs", headers: map[string]string{"X-Forwarded-For": "203.0.113.5"}}, false},
		{"from another machine", req{method: "GET", path: "/api/v1/runs", remoteAddr: "203.0.113.5:5000"}, false},
		{"files", req{method: "GET", path: "/api/v1/fs/tree"}, false},
		{"terminals", req{method: "POST", path: "/api/v1/terminals", body: "{}"}, false},
	} {
		tc.r.noCookie, tc.r.token = true, testToken
		if rec := do(t, s, tc.r); (rec.Code != http.StatusUnauthorized) != tc.through {
			t.Errorf("token, %s: %d (%s)", tc.name, rec.Code, rec.Body)
		}
	}

	// Another browser while the first is signed in: asked first; nothing changes yet.
	rec = signInAs(t, s, "198.51.100.7")
	var res api.SignInResult
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &res) != nil || res.SignedIn || res.TakeOver == nil ||
		res.TakeOver.IP != "203.0.113.5" || res.TakeOver.Ticket == "" || len(rec.Result().Cookies()) != 0 {
		t.Fatalf("second browser: %d %s", rec.Code, rec.Body)
	}
	if rec := do(t, s, req{method: "GET", path: "/api/v1/languages", session: first}); rec.Code != 200 {
		t.Errorf("the first browser lost its session before the question was answered: %d", rec.Code)
	}
	rec = do(t, s, req{method: "POST", path: "/api/v1/session/takeover", body: `{"ticket":"made-up"}`, noCookie: true, headers: overHTTPSHeaders})
	if rec.Code != http.StatusUnauthorized || errCode(t, rec) != api.CodeSignInExpired {
		t.Errorf("a made-up ticket: %d %s", rec.Code, rec.Body)
	}
	// "Open it here": the old browser is told where the new sign-in came from.
	second := sessionFrom(t, do(t, s, req{method: "POST", path: "/api/v1/session/takeover",
		body: `{"ticket":"` + res.TakeOver.Ticket + `"}`, noCookie: true,
		headers: map[string]string{"X-Forwarded-Proto": "https", "X-Real-IP": "198.51.100.7"}}))
	if rec := do(t, s, req{method: "GET", path: "/api/v1/languages", session: first}); rec.Code != 401 {
		t.Errorf("old session still works: %d", rec.Code)
	}
	if st := sessionStatus(t, s, req{session: first}); st.SignedIn || st.Ended == nil ||
		st.Ended.Reason != api.SignedOutElsewhere || st.Ended.IP != "198.51.100.7" {
		t.Errorf("old browser told %+v / %+v", st, st.Ended)
	}

	// Log out ends it; the browser is told why afterwards.
	rec = do(t, s, req{method: "DELETE", path: "/api/v1/session", session: second})
	if rec.Code != http.StatusNoContent {
		t.Fatalf("log out: %d", rec.Code)
	}
	if st := sessionStatus(t, s, req{session: second}); st.SignedIn || st.Ended == nil || st.Ended.Reason != api.SignedOutLogOut {
		t.Errorf("after logging out: %+v", st)
	}
	if rec := do(t, s, req{method: "GET", path: "/api/v1/languages", session: second}); rec.Code != 401 {
		t.Errorf("session works after logging out: %d", rec.Code)
	}
	if rec := do(t, s, req{method: "POST", path: "/api/v1/session/active", session: second}); rec.Code != 401 {
		t.Errorf("activity after logging out: %d", rec.Code)
	}
	// Nobody signed in now: the next sign-in isn't asked anything.
	signIn(t, s, "198.51.100.7")
}

func TestSignInRules(t *testing.T) {
	s := newPasswordServer(t)

	// A link with a token is just the page: nothing signs in.
	rec := do(t, s, req{method: "GET", path: "/?token=" + testToken, noCookie: true})
	if rec.Code != http.StatusOK || len(rec.Result().Cookies()) != 0 {
		t.Fatalf("token link: %d %v", rec.Code, rec.Result().Cookies())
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
	rec = do(t, s, req{method: "POST", path: "/api/v1/run/start", body: `{}`, session: cookie, origin: "https://evil.example"})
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
		rec = do(t, s, req{method: tc.method, path: "/api/v1/settings", session: cookie, host: "milli.example.com",
			origin: tc.origin, headers: overHTTPSHeaders})
		if rec.Code != tc.want {
			t.Errorf("%s from %s over HTTPS: %d, want %d", tc.method, tc.origin, rec.Code, tc.want)
		}
	}
}

// A session that ends closes the requests running within it (its event stream).
func TestSignOutEndsOpenStreams(t *testing.T) {
	s := newPasswordServer(t)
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

	do(t, s, req{method: "DELETE", path: "/api/v1/session", session: cookie})
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("the event stream stays open after logging out")
	}
}

// Without a password, Sign in alone signs in, and only by a name nobody else controls.
func TestSignInWithoutPassword(t *testing.T) {
	s, _ := newTestServer(t) // set up without a password; a browser is signed in
	if st := sessionStatus(t, s, req{noCookie: true}); st.SignedIn || st.Password {
		t.Errorf("status: %+v", st)
	}
	if st := sessionStatus(t, s, req{}); !st.SignedIn || st.SignOutAfter != 0 {
		t.Errorf("status when signed in: %+v (no password: never signed out for going unused)", st)
	}
	// Another browser is asked first, like with a password.
	rec := do(t, s, req{method: "POST", path: "/api/v1/session", body: `{"password":""}`, noCookie: true})
	var res api.SignInResult
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &res) != nil || res.TakeOver == nil {
		t.Fatalf("another browser: %d %s", rec.Code, rec.Body)
	}
	// A page on another site's name for this machine (DNS rebinding) can't sign in.
	for _, h := range []string{"evil.example", "evil.example:7070", "localhost.evil.example"} {
		rec := do(t, s, req{method: "POST", path: "/api/v1/session", body: `{"password":""}`, noCookie: true, host: h})
		if rec.Code != http.StatusForbidden {
			t.Errorf("signing in from %s: %d", h, rec.Code)
		}
	}
	for _, h := range []string{"localhost:7070", "127.0.0.1:7070", "[::1]:7070", "192.168.1.20:7070", "203.0.113.5"} {
		if rec := do(t, s, req{method: "GET", path: "/api/v1/session", noCookie: true, host: h}); rec.Code != http.StatusOK {
			t.Errorf("%s: %d", h, rec.Code)
		}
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

// Every API route refuses a request that isn't signed in, with a password or without. The
// routes are read from routes.go itself, so a route added later is checked too.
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
	password := newPasswordServer(t)
	none, _ := newTestServer(t)
	for _, m := range found {
		method, path := m[1], "/api/v1"+params.ReplaceAllString(m[2], "x1")
		for _, tc := range []struct {
			mode string
			s    *Server
			r    req
		}{
			{"password, nothing", password, req{noCookie: true}},
			{"password, a made-up session", password, req{session: "0123456789abcdef"}},
			{"password, a wrong token", password, req{noCookie: true, token: "nope"}},
			{"password, the token from another machine", password, req{noCookie: true, token: testToken, remoteAddr: "203.0.113.5:4000"}},
			{"no password, nothing", none, req{noCookie: true}},
			{"no password, a made-up session", none, req{session: "0123456789abcdef"}},
		} {
			tc.r.method, tc.r.path, tc.r.body = method, path, "{}"
			if rec := do(t, tc.s, tc.r); rec.Code != http.StatusUnauthorized {
				t.Errorf("%s %s (%s): %d, want 401", method, path, tc.mode, rec.Code)
			}
		}
	}
}

// A login.toml Milli can't read (a hand edit gone wrong) isn't quoted to whoever is at the
// sign-in page: the message could hold the password's hash.
func TestSignInDoesNotQuoteLoginFile(t *testing.T) {
	var dir string
	s, _ := newTestServerWith(t, func(_ *Config, store *settings.Store) { dir = store.Dir() })
	if err := os.WriteFile(dir+"/login.toml", []byte("[password]\nhash = JBSWY3DPEHPK3PXP\n"), 0o600); err != nil {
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
func TestSignInOverPlainHTTP(t *testing.T) {
	s := newPasswordServer(t)
	rec := do(t, s, req{method: "POST", path: "/api/v1/session", body: `{"password":"` + testPassword + `"}`, noCookie: true})
	if rec.Code != http.StatusOK {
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
	if rec := do(t, s, req{method: "GET", path: "/api/v1/languages", session: plain}); rec.Code != 200 {
		t.Errorf("API over HTTP with the session: %d", rec.Code)
	}
	// The plain-HTTP cookie doesn't count over HTTPS (only the __Host- one does).
	r := httptest.NewRequest("GET", "/api/v1/languages", nil)
	r.Host = host
	r.Header.Set("X-Forwarded-Proto", "https")
	r.AddCookie(&http.Cookie{Name: api.SessionCookieHTTP, Value: plain})
	r.RemoteAddr = "127.0.0.1:50000"
	rec = httptest.NewRecorder()
	s.handler.ServeHTTP(rec, r)
	if rec.Code != http.StatusUnauthorized {
		t.Errorf("plain-HTTP cookie over HTTPS: %d", rec.Code)
	}
}

// A connection from this machine gets in only when the user running Milli opened it, with
// or without a password (a cookie stolen through another localhost port is useless from
// another account), unless Milli has a public URL (a reverse proxy, as its own user).
func TestOnlyTheUserFromThisMachine(t *testing.T) {
	other := os.Getuid() + 1
	uid, called := os.Getuid(), 0
	var lookupErr error
	lookup := func(string, string) (int, error) { called++; return uid, lookupErr }
	s, _ := newTestServerWith(t, func(cfg *Config, _ *settings.Store) { cfg.PeerUID = lookup })
	signInReq := req{method: "POST", path: "/api/v1/session", body: `{"password":""}`, noCookie: true}

	// No password.
	uid = other
	for _, r := range []req{signInReq, {method: "GET", path: "/"}, {method: "GET", path: "/api/v1/languages"}} {
		if rec := do(t, s, r); rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "public-url") {
			t.Errorf("another user, %s %s: %d %s", r.method, r.path, rec.Code, rec.Body)
		}
	}
	uid, lookupErr = os.Getuid(), os.ErrNotExist // can't tell: refused
	if rec := do(t, s, signInReq); rec.Code != http.StatusForbidden {
		t.Errorf("unknown user: %d", rec.Code)
	}
	lookupErr = nil
	if rec := do(t, s, req{method: "GET", path: "/api/v1/languages"}); rec.Code != http.StatusOK {
		t.Errorf("the user: %d %s", rec.Code, rec.Body)
	}
	// Another machine (Milli listening on every network): not looked up.
	called, uid = 0, other
	do(t, s, req{method: "GET", path: "/api/v1/languages", remoteAddr: "203.0.113.5:40000", host: "203.0.113.5:7070"})
	if called != 0 {
		t.Error("a connection from another machine was looked up")
	}

	// A password: another user is still refused, even with the session (a stolen cookie).
	p := newPasswordServer(t)
	cookie := signIn(t, p, "127.0.0.1")
	cfg := p.cfg
	cfg.PeerUID = lookup
	p = New(cfg)
	for _, r := range []req{
		{method: "POST", path: "/api/v1/session", body: `{"password":"` + testPassword + `"}`, noCookie: true},
		{method: "GET", path: "/api/v1/languages", session: cookie},
	} {
		if rec := do(t, p, r); rec.Code != http.StatusForbidden {
			t.Errorf("a password, another user, %s %s: %d %s", r.method, r.path, rec.Code, rec.Body)
		}
	}
	// Through the machine's own network address, not loopback: checked too.
	hr := httptest.NewRequest("GET", "/api/v1/languages", nil)
	hr.Host, hr.RemoteAddr = "192.0.2.10:7070", "192.0.2.10:50000"
	hr = hr.WithContext(context.WithValue(hr.Context(), http.LocalAddrContextKey, &net.TCPAddr{IP: net.ParseIP("192.0.2.10"), Port: 7070}))
	hr.AddCookie(&http.Cookie{Name: "milli_session", Value: cookie})
	rec := httptest.NewRecorder()
	p.handler.ServeHTTP(rec, hr)
	if rec.Code != http.StatusForbidden {
		t.Errorf("another user through the machine's own address: %d %s", rec.Code, rec.Body)
	}

	// A public URL: a reverse proxy runs as its own user, and is let through.
	cfg.PublicURL, _ = address.ParsePublicURL("https://milli.example.com")
	proxied := New(cfg)
	rec = do(t, proxied, req{method: "POST", path: "/api/v1/session", body: `{"password":"` + testPassword + `"}`,
		noCookie: true, host: "milli.example.com", origin: "https://milli.example.com", headers: overHTTPSHeaders})
	if rec.Code == http.StatusForbidden {
		t.Errorf("a proxy with a public URL: %d %s", rec.Code, rec.Body)
	}
}

func TestSameMachine(t *testing.T) {
	own := func() []netip.Addr {
		return []netip.Addr{netip.MustParseAddr("10.1.2.3"), netip.MustParseAddr("2001:db8::3"), netip.MustParseAddr("fe80::1")}
	}
	for _, c := range []struct {
		remote, local string
		want          bool
	}{
		{"127.0.0.1:5000", "127.0.0.1:7070", true},
		{"[::1]:5000", "[::1]:7070", true},
		{"[::ffff:127.0.0.1]:5000", "127.0.0.1:7070", true},
		{"192.0.2.10:5000", "192.0.2.10:7070", true}, // to its own address, from it
		{"10.1.2.3:5000", "192.0.2.10:7070", true},   // from another of its addresses
		{"[2001:db8::3]:5000", "[2001:db8::9]:7070", true},
		{"[fe80::1%eth0]:5000", "[fe80::2%eth0]:7070", true}, // link-local: the list has no card's name
		{"[fe80::9%eth0]:5000", "[fe80::9%eth1]:7070", true},
		{"[fe80::9%eth0]:5000", "[fe80::2%eth0]:7070", false},
		{"203.0.113.5:5000", "192.0.2.10:7070", false},
		{"not an address", "", false},
	} {
		if got := sameMachine(c.remote, c.local, own); got != c.want {
			t.Errorf("sameMachine(%s, %s) = %v, want %v", c.remote, c.local, got, c.want)
		}
	}
}

// Through a real connection, with the real lookup (/proc): the user running the test gets in.
func TestOnlyTheUserOverARealConnection(t *testing.T) {
	s, _ := newTestServer(t)
	cfg := s.cfg
	cfg.PeerUID = nil // the real one
	s = New(cfg)
	lns, err := address.Listen("", 0)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- s.Serve(ctx, lns, nil) }()
	t.Cleanup(func() { cancel(); <-done })
	for _, ln := range lns { // 127.0.0.1, and ::1 where there is IPv6
		res, err := http.Get("http://" + ln.Addr().String() + "/")
		if err != nil {
			t.Fatal(err)
		}
		_ = res.Body.Close()
		if res.StatusCode != http.StatusOK {
			t.Errorf("the page at %s, as the user running Milli: %d", ln.Addr(), res.StatusCode)
		}
	}
}

// Wrong passwords past the free ones: the next try is answered 429 with Retry-After,
// without checking the password.
func TestSignInTooManyAttempts(t *testing.T) {
	s := newPasswordServer(t)
	wrong := req{method: "POST", path: "/api/v1/session", body: `{"password":"nope"}`, noCookie: true}
	for range 6 {
		if rec := do(t, s, wrong); rec.Code != http.StatusUnauthorized {
			t.Fatalf("wrong password: %d %s", rec.Code, rec.Body)
		}
	}
	rec := do(t, s, req{method: "POST", path: "/api/v1/session", body: `{"password":"` + testPassword + `"}`, noCookie: true})
	if rec.Code != http.StatusTooManyRequests || rec.Header().Get("Retry-After") != "1" ||
		!strings.Contains(rec.Body.String(), string(api.CodeTooMany)) {
		t.Fatalf("after too many wrong passwords: %d %q %s", rec.Code, rec.Header().Get("Retry-After"), rec.Body)
	}
}
