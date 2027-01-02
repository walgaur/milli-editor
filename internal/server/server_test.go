package server

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"milli/internal/api"
	"milli/internal/auth"
	"milli/internal/runner"
	"milli/internal/settings"
	"milli/internal/testcases"
	"milli/internal/workspace"
)

const (
	testToken = "secret-token"
	host      = "localhost:7070"
)

type fakeRunner struct{}

// Start runs nothing: it sends a started event, some output and the result at once.
func (fakeRunner) Start(_ context.Context, req runner.Request, emit func(api.RunEvent)) (string, error) {
	go func() {
		emit(api.RunEvent{Type: api.RunEventStarted, ID: "r1"})
		emit(api.RunEvent{Type: api.RunEventOutput, Stream: api.StreamStdout, Data: "ran " + req.FileName})
		res := api.RunResult{Status: api.StatusSuccess}
		if req.Interactive {
			res.Message = "interactive"
		}
		emit(api.RunEvent{Type: api.RunEventResult, Result: &res})
	}()
	return "r1", nil
}

func (fakeRunner) Wait(context.Context) {}

func (fakeRunner) StopRun(string) error { return runner.ErrRunNotFound }

func (fakeRunner) StopClient(string) {}

func (fakeRunner) WriteStdin(id, _ string, eof bool) error {
	switch {
	case id != "r1":
		return runner.ErrRunNotFound
	case eof:
		return runner.ErrStdinClosed
	}
	return nil
}

type fakeLanguages struct{}

func (fakeLanguages) List(context.Context) []api.Language {
	return []api.Language{{ID: "c", Name: "C", Available: true}}
}

func (fakeLanguages) Refresh() {}

type fakeFonts struct{}

func (fakeFonts) List(refresh bool) []api.Font {
	return []api.Font{{Family: "Test Mono", Monospace: true}, {Family: "Test Sans"}}
}

type staticUI struct{}

func (staticUI) ServeHTTP(w http.ResponseWriter, _ *http.Request) {
	_, _ = w.Write([]byte("<html>ui</html>"))
}

func newTestServer(t *testing.T) (*Server, string) {
	t.Helper()
	return newTestServerWith(t, nil)
}

// sessions are the test servers' signed-in sessions, by their Auth (servers made from
// another one's config share it): what do sends unless told otherwise.
var sessions sync.Map // *auth.Sessions → string

// sessionOf is the session newTestServerWith signed in with ("" when it has a password).
func sessionOf(s *Server) string {
	v, _ := sessions.Load(s.cfg.Auth)
	id, _ := v.(string)
	return id
}

// sessionCookieOf is that session as a plain-HTTP cookie, for requests made without do.
func sessionCookieOf(s *Server) *http.Cookie {
	return &http.Cookie{Name: api.SessionCookieHTTP, Value: sessionOf(s)}
}

// newTestServerWith is newTestServer with a last say on the config and login.toml (e.g. a
// password). Milli is set up without a password and, unless change gave it one, a browser
// is signed in (sessionOf).
func newTestServerWith(t *testing.T, change func(*Config, *settings.Store)) (*Server, string) {
	t.Helper()
	store, err := settings.NewStore(filepath.Join(t.TempDir(), "cfg"), filepath.Join(t.TempDir(), "state"), map[string]string{"c": "-O2"})
	if err != nil {
		t.Fatal(err)
	}
	root, _ := filepath.EvalSymlinks(t.TempDir())
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	w, err := workspace.NewWatcher(log)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { w.Close() })
	ws := workspace.NewService(store, w)
	cases := testcases.NewStore(filepath.Join(t.TempDir(), "cases"))
	ws.SetTestCases(func(root string, temporary bool) workspace.CaseStore {
		if temporary {
			return cases
		}
		return cases.InFolder(root)
	})
	if err := ws.Open(root); err != nil {
		t.Fatal(err)
	}
	if err := store.UpdateLogin(func(l *settings.Login) error { l.NoPassword = true; return nil }); err != nil {
		t.Fatal(err)
	}
	signIns, err := auth.NewSessions(store, func() time.Duration { return 30 * time.Minute }, log)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(signIns.Close)
	cfg := Config{
		Token: func() string { return testToken },
		Auth:  signIns,
		// Requests in these tests come from the user running them.
		PeerUID:   func(string, string) (int, error) { return os.Getuid(), nil },
		Languages: fakeLanguages{},
		Settings:  store,
		Runner:    fakeRunner{},
		Workspace: ws,
		Fonts:     fakeFonts{},
		WebUI:     staticUI{},
		Log:       log,
	}
	if change != nil {
		change(&cfg, store)
	}
	srv := New(cfg)
	if !cfg.Auth.NeedsPassword() {
		rec := do(t, srv, req{method: "POST", path: "/api/v1/session", body: `{"password":""}`, noCookie: true})
		var id string
		for _, c := range rec.Result().Cookies() {
			id = c.Value
		}
		if rec.Code != http.StatusOK || id == "" {
			t.Fatalf("sign in: %d %s", rec.Code, rec.Body)
		}
		sessions.Store(cfg.Auth, id)
	}
	return srv, root
}

type req struct {
	method, path, body string
	host, origin       string
	noCookie           bool   // no session (unless session says one)
	session            string // the session cookie, in place of the test server's
	token              string // the tray's token cookie
	page               string // X-Milli-Page
	headers            map[string]string
	remoteAddr         string // default: this machine
}

func do(t *testing.T, s *Server, r req) *httptest.ResponseRecorder {
	t.Helper()
	hr := httptest.NewRequest(r.method, r.path, strings.NewReader(r.body))
	hr.Host = host
	if r.host != "" {
		hr.Host = r.host
	}
	if r.origin != "" {
		hr.Header.Set("Origin", r.origin)
	}
	if r.page != "" {
		hr.Header.Set(pageHeader, r.page)
	}
	session := r.session
	if session == "" && !r.noCookie {
		session = sessionOf(s)
	}
	if session != "" {
		// The browser has the cookie its sign-in set: the HTTPS one or the plain HTTP one.
		name := api.SessionCookieHTTP
		if r.headers["X-Forwarded-Proto"] == "https" {
			name = api.SessionCookie
		}
		hr.AddCookie(&http.Cookie{Name: name, Value: session})
	}
	if r.token != "" {
		hr.AddCookie(&http.Cookie{Name: cookieName, Value: r.token})
	}
	for k, v := range r.headers {
		hr.Header.Set(k, v)
	}
	hr.RemoteAddr = "127.0.0.1:50000"
	if r.remoteAddr != "" {
		hr.RemoteAddr = r.remoteAddr
	}
	rec := httptest.NewRecorder()
	s.handler.ServeHTTP(rec, hr)
	return rec
}

func errCode(t *testing.T, rec *httptest.ResponseRecorder) api.ErrorCode {
	t.Helper()
	var body api.ErrorBody
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("not an error body: %q", rec.Body.String())
	}
	return body.Error.Code
}

// orderRunner records when the server waits for its runs on shutdown.
type orderRunner struct {
	fakeRunner
	waits      *atomic.Int32
	listenerUp *atomic.Bool
	addr       string
}

func (o orderRunner) Wait(context.Context) {
	o.waits.Add(1)
	conn, err := net.DialTimeout("tcp", o.addr, time.Second)
	if err == nil {
		conn.Close()
		o.listenerUp.Store(true)
	}
}

// Shutting down: the HTTP server stops taking requests first, then the runs are stopped
// and waited for, once.
func TestShutdownOrder(t *testing.T) {
	s, _ := newTestServer(t)
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	waits, up := &atomic.Int32{}, &atomic.Bool{}
	cfg := s.cfg
	cfg.Runner = orderRunner{waits: waits, listenerUp: up, addr: ln.Addr().String()}
	s = New(cfg)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- s.Serve(ctx, []net.Listener{ln}, nil) }()
	cancel()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if n := waits.Load(); n != 1 {
		t.Errorf("runs waited for %d times, want once", n)
	}
	if up.Load() {
		t.Error("still taking connections while the runs were stopped")
	}
}
