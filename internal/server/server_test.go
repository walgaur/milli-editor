package server

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"

	"milli/internal/address"
	"milli/internal/api"
	"milli/internal/auth"
	"milli/internal/git"
	"milli/internal/runner"
	"milli/internal/settings"
	"milli/internal/terminal"
	"milli/internal/testcases"
	"milli/internal/workspace"
)

const (
	testPort  = 7070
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

func TestFontsAPI(t *testing.T) {
	s, _ := newTestServer(t)
	rec := do(t, s, req{method: "GET", path: "/api/v1/fonts"})
	var list api.FontList
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil || len(list.Fonts) != 2 || !list.Fonts[0].Monospace {
		t.Fatalf("fonts: %d %s", rec.Code, rec.Body)
	}
	if rec := do(t, s, req{method: "GET", path: "/api/v1/fonts", noCookie: true}); rec.Code != http.StatusUnauthorized {
		t.Fatalf("fonts without cookie: %d", rec.Code)
	}
}

// Console input reaches an interactive run; errors map to their API codes.
func TestRunStdinAPI(t *testing.T) {
	s, _ := newTestServer(t)
	tests := []struct {
		path, body string
		status     int
		code       string
	}{
		{"/api/v1/run/r1/stdin", `{"data":"x\n"}`, http.StatusNoContent, ""},
		{"/api/v1/run/nope/stdin", `{"data":"x"}`, http.StatusNotFound, api.CodeRunNotFound},
		{"/api/v1/run/r1/stdin", `{"data":"","eof":true}`, http.StatusConflict, api.CodeStdinClosed},
		{"/api/v1/run/r1/stdin", `{"bogus":1}`, http.StatusBadRequest, api.CodeBadRequest},
	}
	for _, tt := range tests {
		rec := do(t, s, req{method: "POST", path: tt.path, body: tt.body})
		if rec.Code != tt.status || (tt.code != "" && errCode(t, rec) != tt.code) {
			t.Fatalf("%s %s: %d %s", tt.path, tt.body, rec.Code, rec.Body)
		}
	}
	if rec := do(t, s, req{method: "POST", path: "/api/v1/run/start", body: `{}`, noCookie: true}); rec.Code != http.StatusUnauthorized {
		t.Fatalf("run without cookie: %d", rec.Code)
	}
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
	store, err := settings.NewStore(filepath.Join(t.TempDir(), "cfg"), map[string]string{"c": "-O2"})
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
		Port:  testPort,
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

func errCode(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	var body api.ErrorBody
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("not an error body: %q", rec.Body.String())
	}
	return body.Error.Code
}

func TestSecurityMiddleware(t *testing.T) {
	s, _ := newTestServer(t)
	tests := []struct {
		name     string
		r        req
		status   int
		wantCode string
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

func TestFileOperationsAPI(t *testing.T) {
	s, root := newTestServer(t)
	jsonOK := func(r req, status int, out any) {
		t.Helper()
		rec := do(t, s, r)
		if rec.Code != status {
			t.Fatalf("%s %s: status %d, want %d; body %s", r.method, r.path, rec.Code, status, rec.Body)
		}
		if out != nil {
			if err := json.Unmarshal(rec.Body.Bytes(), out); err != nil {
				t.Fatal(err)
			}
		}
	}

	var created api.FileVersion
	jsonOK(req{method: "POST", path: "/api/v1/fs/file", body: `{"path":"main.c"}`}, 201, &created)
	jsonOK(req{method: "POST", path: "/api/v1/fs/dir", body: `{"path":"lib"}`}, 201, nil)

	var saved api.FileVersion
	body, _ := json.Marshal(api.SaveFileRequest{Path: "main.c", Content: "int main(){}", BaseVersion: created.Version})
	jsonOK(req{method: "PUT", path: "/api/v1/fs/file", body: string(body)}, 200, &saved)

	var file api.FileContent
	jsonOK(req{method: "GET", path: "/api/v1/fs/file?path=main.c"}, 200, &file)
	if file.Content != "int main(){}" || file.Version != saved.Version {
		t.Fatalf("file = %+v", file)
	}

	// Stale base version → 409 conflict.
	rec := do(t, s, req{method: "PUT", path: "/api/v1/fs/file", body: string(body)})
	if rec.Code != http.StatusConflict || errCode(t, rec) != api.CodeConflict {
		t.Fatalf("stale save: %d %s", rec.Code, rec.Body)
	}

	var tree api.TreeResult
	jsonOK(req{method: "GET", path: "/api/v1/fs/tree?path="}, 200, &tree)
	if len(tree.Entries) != 2 || tree.Entries[0].Path != "lib" {
		t.Fatalf("tree = %+v", tree)
	}

	jsonOK(req{method: "POST", path: "/api/v1/fs/rename", body: `{"from":"main.c","to":"lib/main.c"}`}, 200, nil)
	rec = do(t, s, req{method: "POST", path: "/api/v1/fs/file", body: `{"path":"lib/main.c"}`})
	if rec.Code != http.StatusConflict || errCode(t, rec) != api.CodeExists {
		t.Fatalf("duplicate create: %d %s", rec.Code, rec.Body)
	}

	// Path safety at the API level.
	for _, p := range []string{"../etc/passwd", "/etc/passwd", "lib/../../x"} {
		rec = do(t, s, req{method: "GET", path: "/api/v1/fs/file?path=" + p})
		if rec.Code != http.StatusBadRequest || errCode(t, rec) != api.CodeInvalidPath {
			t.Fatalf("path %q: %d %s", p, rec.Code, rec.Body)
		}
	}

	// Binary and missing files.
	if err := os.WriteFile(filepath.Join(root, "a.out"), []byte{0, 1, 2}, 0o644); err != nil {
		t.Fatal(err)
	}
	rec = do(t, s, req{method: "GET", path: "/api/v1/fs/file?path=a.out"})
	if rec.Code != http.StatusUnprocessableEntity || errCode(t, rec) != api.CodeBinaryFile {
		t.Fatalf("binary: %d %s", rec.Code, rec.Body)
	}
	rec = do(t, s, req{method: "GET", path: "/api/v1/fs/file?path=nope.c"})
	if rec.Code != http.StatusNotFound {
		t.Fatalf("missing: %d", rec.Code)
	}

	rec = do(t, s, req{method: "DELETE", path: "/api/v1/fs/entry?path=lib"})
	if rec.Code != http.StatusNoContent {
		t.Fatalf("delete: %d %s", rec.Code, rec.Body)
	}
	if _, err := os.Stat(filepath.Join(root, "lib")); !os.IsNotExist(err) {
		t.Fatal("lib not deleted")
	}
	rec = do(t, s, req{method: "DELETE", path: "/api/v1/fs/entry?path="})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("delete root: %d", rec.Code)
	}
}

func TestSettingsStateWorkspaceAPI(t *testing.T) {
	s, root := newTestServer(t)

	rec := do(t, s, req{method: "GET", path: "/api/v1/settings"})
	var st api.Settings
	if err := json.Unmarshal(rec.Body.Bytes(), &st); err != nil || st.Editor.FontSize != 14 {
		t.Fatalf("settings: %s", rec.Body)
	}
	st.Editor.FontSize = 99
	b, _ := json.Marshal(st)
	if rec = do(t, s, req{method: "PUT", path: "/api/v1/settings", body: string(b)}); rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid settings accepted: %d", rec.Code)
	}
	st.Editor.FontSize = 18
	b, _ = json.Marshal(st)
	if rec = do(t, s, req{method: "PUT", path: "/api/v1/settings", body: string(b)}); rec.Code != http.StatusOK {
		t.Fatalf("valid settings rejected: %d %s", rec.Code, rec.Body)
	}
	if rec = do(t, s, req{method: "PUT", path: "/api/v1/settings", body: `{"bogus":1}`}); rec.Code != http.StatusBadRequest {
		t.Fatalf("unknown field accepted: %d", rec.Code)
	}

	rec = do(t, s, req{method: "PATCH", path: "/api/v1/state", body: `{"explorerWidth":321,"languageOverrides":{"/x/a.c":"cpp"}}`})
	var state api.State
	if err := json.Unmarshal(rec.Body.Bytes(), &state); err != nil || state.ExplorerWidth != 321 || state.LanguageOverrides["/x/a.c"] != "cpp" {
		t.Fatalf("state: %s", rec.Body)
	}

	rec = do(t, s, req{method: "GET", path: "/api/v1/workspace"})
	var ws api.Workspace
	if err := json.Unmarshal(rec.Body.Bytes(), &ws); err != nil || ws.Root != root {
		t.Fatalf("workspace: %s", rec.Body)
	}
	other, _ := filepath.EvalSymlinks(t.TempDir())
	b, _ = json.Marshal(api.OpenWorkspaceRequest{Path: other})
	if rec = do(t, s, req{method: "PUT", path: "/api/v1/workspace", body: string(b)}); rec.Code != http.StatusOK {
		t.Fatalf("open folder: %d %s", rec.Code, rec.Body)
	}
	if rec = do(t, s, req{method: "PUT", path: "/api/v1/workspace", body: `{"path":"relative"}`}); rec.Code != http.StatusBadRequest {
		t.Fatalf("relative folder accepted: %d", rec.Code)
	}
}

// File changes reach the page's event stream as "fs" events.
func TestFileEventsOnEventStream(t *testing.T) {
	s, _ := newTestServer(t)
	ts := httptest.NewServer(s.handler)
	t.Cleanup(ts.Close) // after the stream is cancelled (cleanups run last-first)

	stream := openEvents(t, s, ts, "")
	create, _ := http.NewRequest("POST", ts.URL+"/api/v1/fs/file", strings.NewReader(`{"path":"new.py"}`))
	create.Host = host
	create.AddCookie(sessionCookieOf(s))
	if cr, err := http.DefaultClient.Do(create); err != nil || cr.StatusCode != 201 {
		t.Fatalf("create: %v %v", err, cr)
	}
	stream.waitFor(t, "event: fs\ndata: {\"type\":\"created\",\"path\":\"new.py\"}\n\n")
}

// eventStream reads a GET /events response.
type eventStream struct {
	body io.ReadCloser
	got  string
}

// openEvents opens the event stream with the given query ("" for none) and checks it is
// Server-Sent Events.
func openEvents(t *testing.T, s *Server, ts *httptest.Server, query string) *eventStream {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	r, _ := http.NewRequestWithContext(ctx, "GET", ts.URL+"/api/v1/events"+query, nil)
	r.Host = host
	r.AddCookie(sessionCookieOf(s))
	resp, err := http.DefaultClient.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { resp.Body.Close() })
	if ct := resp.Header.Get("Content-Type"); ct != "text/event-stream" {
		t.Fatalf("content type %q", ct)
	}
	es := &eventStream{body: resp.Body}
	es.waitFor(t, ": connected\n\n")
	return es
}

// waitFor reads until want has arrived.
func (es *eventStream) waitFor(t *testing.T, want string) {
	t.Helper()
	buf := make([]byte, 4096)
	for !strings.Contains(es.got, want) {
		n, err := es.body.Read(buf)
		if err != nil {
			t.Fatalf("waiting for %q: %v (got %q)", want, err, es.got)
		}
		es.got += string(buf[:n])
	}
}

func TestTemporaryWorkspaceAPI(t *testing.T) {
	tmp, _ := filepath.EvalSymlinks(t.TempDir())
	t.Setenv("TMPDIR", tmp)
	s, root := newTestServer(t)

	if rec := do(t, s, req{method: "PUT", path: "/api/v1/workspace", body: `{"path":"/x","temporary":true}`}); rec.Code != http.StatusBadRequest {
		t.Fatalf("path + temporary accepted: %d", rec.Code)
	}
	if rec := do(t, s, req{method: "POST", path: "/api/v1/workspace/move", body: `{"path":"` + root + `"}`}); rec.Code != http.StatusBadRequest {
		t.Fatalf("move while not temporary: %d %s", rec.Code, rec.Body)
	}
	rec := do(t, s, req{method: "PUT", path: "/api/v1/workspace", body: `{"temporary":true}`})
	var ws api.Workspace
	if err := json.Unmarshal(rec.Body.Bytes(), &ws); err != nil || !ws.Temporary || ws.Prompt || !strings.HasPrefix(ws.Root, tmp) {
		t.Fatalf("temporary workspace: %d %s", rec.Code, rec.Body)
	}
	if rec = do(t, s, req{method: "POST", path: "/api/v1/fs/file", body: `{"path":"main.c"}`}); rec.Code != http.StatusCreated && rec.Code != http.StatusOK {
		t.Fatalf("create in temporary: %d %s", rec.Code, rec.Body)
	}

	// Moving into the old folder, which has main.c already: conflict with the paths.
	if err := os.WriteFile(filepath.Join(root, "main.c"), []byte("mine"), 0o644); err != nil {
		t.Fatal(err)
	}
	rec = do(t, s, req{method: "POST", path: "/api/v1/workspace/move", body: `{"path":"` + root + `"}`})
	var body api.ErrorBody
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || rec.Code != http.StatusConflict ||
		body.Error.Code != api.CodeExists || strings.Join(body.Error.Paths, ",") != "main.c" {
		t.Fatalf("move conflict: %d %s", rec.Code, rec.Body)
	}
	rec = do(t, s, req{method: "POST", path: "/api/v1/workspace/move", body: `{"path":"` + root + `","overwrite":true}`})
	if err := json.Unmarshal(rec.Body.Bytes(), &ws); err != nil || rec.Code != http.StatusOK || ws.Temporary || ws.Root != root {
		t.Fatalf("move: %d %s", rec.Code, rec.Body)
	}
	if data, _ := os.ReadFile(filepath.Join(root, "main.c")); len(data) != 0 {
		t.Fatalf("main.c not replaced: %q", data)
	}

	if rec = do(t, s, req{method: "POST", path: "/api/v1/fs/reveal", body: `{"path":"../x"}`}); rec.Code != http.StatusBadRequest {
		t.Fatalf("reveal outside the folder: %d", rec.Code)
	}
}

func TestTestCasesAPI(t *testing.T) {
	s, root := newTestServer(t)
	if err := os.WriteFile(filepath.Join(root, "a.py"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	rec := do(t, s, req{method: "GET", path: "/api/v1/cases?path=a.py"})
	if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != `{"path":"a.py","cases":[],"version":"","file":".milli/tests/a.py.toml"}` {
		t.Fatalf("empty: %d %s", rec.Code, rec.Body)
	}
	body := `{"path":"a.py","cases":[{"id":"x1","input":"5\n","expected":"10\n"}],"version":""}`
	rec = do(t, s, req{method: "PUT", path: "/api/v1/cases", body: body})
	var saved api.SavedTestCases
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &saved) != nil || saved.Version == "" {
		t.Fatalf("put: %d %s", rec.Code, rec.Body)
	}
	// Kept in the folder; read back with ids by position.
	file := filepath.Join(root, ".milli", "tests", "a.py.toml")
	if data, _ := os.ReadFile(file); !strings.Contains(string(data), "input = '''\n5\n'''") {
		t.Fatalf("file: %s", data)
	}
	want := `{"path":"a.py","cases":[{"id":"1","input":"5\n","expected":"10\n"}],"version":"` + saved.Version + `","file":".milli/tests/a.py.toml"}`
	if rec = do(t, s, req{method: "GET", path: "/api/v1/cases?path=a.py"}); strings.TrimSpace(rec.Body.String()) != want {
		t.Fatalf("get: %s", rec.Body)
	}
	// From an old version: refused.
	rec = do(t, s, req{method: "PUT", path: "/api/v1/cases", body: `{"path":"a.py","cases":[{"id":"1","input":"6","expected":""}],"version":""}`})
	if rec.Code != http.StatusConflict || errCode(t, rec) != api.CodeConflict {
		t.Fatalf("old version: %d %s", rec.Code, rec.Body)
	}
	// A file that can't be read (a merge left markers in it) is reported, and kept.
	_ = os.WriteFile(file, []byte("<<<<<<< HEAD\n"), 0o644)
	if rec = do(t, s, req{method: "GET", path: "/api/v1/cases?path=a.py"}); rec.Code != http.StatusUnprocessableEntity || errCode(t, rec) != api.CodeCasesUnreadable ||
		!strings.Contains(rec.Body.String(), `"paths":[".milli/tests/a.py.toml"]`) {
		t.Fatalf("unreadable: %d %s", rec.Code, rec.Body)
	}
	// Its file gone (renamed outside Milli): listed, given to another file.
	_ = os.WriteFile(file, []byte("[[case]]\ninput = 'x'\n"), 0o644)
	_ = os.Rename(filepath.Join(root, "a.py"), filepath.Join(root, "b.py"))
	if rec = do(t, s, req{method: "GET", path: "/api/v1/cases/orphans"}); strings.TrimSpace(rec.Body.String()) != `{"files":[{"path":"a.py","cases":1}]}` {
		t.Fatalf("orphans: %s", rec.Body)
	}
	if rec = do(t, s, req{method: "POST", path: "/api/v1/cases/attach", body: `{"from":"a.py","to":"b.py"}`}); rec.Code != http.StatusOK {
		t.Fatalf("attach: %d %s", rec.Code, rec.Body)
	}
	if rec = do(t, s, req{method: "DELETE", path: "/api/v1/cases?path=b.py"}); rec.Code != http.StatusNoContent {
		t.Fatalf("delete: %d %s", rec.Code, rec.Body)
	}
	if _, err := os.Stat(filepath.Join(root, ".milli")); !os.IsNotExist(err) {
		t.Fatalf(".milli left: %v", err)
	}
	_ = os.WriteFile(filepath.Join(root, "a.py"), nil, 0o644)
	big := strings.Repeat("x", api.MaxTestCaseBytes+1)
	rec = do(t, s, req{method: "PUT", path: "/api/v1/cases", body: `{"path":"a.py","cases":[{"id":"1","input":"` + big + `","expected":""}]}`})
	if rec.Code != http.StatusRequestEntityTooLarge || errCode(t, rec) != api.CodeCaseTooLarge {
		t.Fatalf("too large: %d %s", rec.Code, errCode(t, rec))
	}
	if rec = do(t, s, req{method: "GET", path: "/api/v1/cases?path=../etc/passwd"}); rec.Code != http.StatusBadRequest {
		t.Fatalf("escape: %d", rec.Code)
	}
	// State remembers the test case mode.
	rec = do(t, s, req{method: "PATCH", path: "/api/v1/state", body: `{"testCases":true}`})
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"testCases":true`) {
		t.Fatalf("state: %d %s", rec.Code, rec.Body)
	}
}

type fakeSystem struct{}

func (fakeSystem) Subscribe() (<-chan api.SystemStats, func()) {
	ch := make(chan api.SystemStats, 1)
	ch <- api.SystemStats{Time: 2}
	return ch, func() {}
}

// System usage is on the event stream only for pages that ask for it (system=1).
func TestSystemOnEventStream(t *testing.T) {
	s, _ := newTestServer(t)
	s.cfg.System = fakeSystem{}
	s.handler = s.routes()
	ts := httptest.NewServer(s.handler)
	t.Cleanup(ts.Close) // after the stream is cancelled (cleanups run last-first)
	stream := openEvents(t, s, ts, "?system=1")
	stream.waitFor(t, "event: system\ndata: {")
	if !strings.Contains(stream.got, `"time":2`) {
		t.Fatalf("stream = %q", stream.got)
	}
}

// countingSystem is a sampler that counts who listens.
type countingSystem struct{ listening *atomic.Int32 }

func (c countingSystem) Subscribe() (<-chan api.SystemStats, func()) {
	c.listening.Add(1)
	ch := make(chan api.SystemStats, 1)
	ch <- api.SystemStats{Time: 3}
	return ch, func() { c.listening.Add(-1) }
}

// A page switches system usage on and off on its open stream (hidden, shown again), so
// the stream never closes and no file change made meanwhile is lost.
func TestSystemSwitchedOnTheOpenStream(t *testing.T) {
	s, _ := newTestServer(t)
	listening := &atomic.Int32{}
	s.cfg.System = countingSystem{listening}
	s.handler = s.routes()
	ts := httptest.NewServer(s.handler)
	t.Cleanup(ts.Close)
	if rec := do(t, s, req{method: "POST", path: "/api/v1/pages/p1/system", body: `{"on":true}`}); rec.Code != http.StatusNotFound {
		t.Fatalf("no stream open: %d", rec.Code)
	}
	stream := openEvents(t, s, ts, "?client=p1&system=0")
	waitUntil := func(what string, ok func() bool) {
		t.Helper()
		for deadline := time.Now().Add(5 * time.Second); !ok(); time.Sleep(10 * time.Millisecond) {
			if time.Now().After(deadline) {
				t.Fatal(what)
			}
		}
	}
	if rec := do(t, s, req{method: "POST", path: "/api/v1/pages/p1/system", body: `{"on":true}`}); rec.Code != http.StatusNoContent {
		t.Fatalf("on: %d %s", rec.Code, rec.Body)
	}
	stream.waitFor(t, "event: system\ndata: {")
	waitUntil("not listening after on", func() bool { return listening.Load() == 1 })
	if rec := do(t, s, req{method: "POST", path: "/api/v1/pages/p1/system", body: `{"on":false}`}); rec.Code != http.StatusNoContent {
		t.Fatalf("off: %d %s", rec.Code, rec.Body)
	}
	waitUntil("still listening after off", func() bool { return listening.Load() == 0 })
	// The same stream still carries file changes.
	if _, err := s.cfg.Workspace.CreateFile("after.txt"); err != nil {
		t.Fatal(err)
	}
	stream.waitFor(t, `"path":"after.txt"`)
}

func TestRunStartAndPageEvents(t *testing.T) {
	s, _ := newTestServer(t)
	srv := httptest.NewServer(s.handler)
	defer srv.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	open := func(path string) *http.Response {
		t.Helper()
		r, _ := http.NewRequestWithContext(ctx, "GET", srv.URL+path, nil)
		r.Host = host
		r.AddCookie(sessionCookieOf(s))
		res, err := http.DefaultClient.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	// The page connects its event stream, then starts a run.
	events := open("/api/v1/events?client=page-1")
	defer events.Body.Close()

	if rec := do(t, s, req{method: "POST", path: "/api/v1/run/start", body: `{"fileName":"a.py","language":"python","content":"","stdin":""}`}); rec.Code != http.StatusBadRequest {
		t.Fatalf("start without client: %d", rec.Code)
	}
	rec := do(t, s, req{method: "POST", path: "/api/v1/run/start", body: `{"fileName":"a.py","language":"python","content":"","stdin":"","client":"page-1","path":"x/a.py"}`})
	var started api.RunStarted
	if err := json.Unmarshal(rec.Body.Bytes(), &started); err != nil || rec.Code != http.StatusAccepted || started.ID == "" {
		t.Fatalf("start: %d %s", rec.Code, rec.Body)
	}

	// Its events arrive as named "run" events carrying the run id.
	buf := make([]byte, 8192)
	var got string
	deadline := time.Now().Add(3 * time.Second)
	for !strings.Contains(got, `"type":"result"`) && time.Now().Before(deadline) {
		n, err := events.Body.Read(buf)
		if err != nil {
			t.Fatalf("stream: %v (got %q)", err, got)
		}
		got += string(buf[:n])
	}
	if !strings.Contains(got, "event: run\ndata: {\"run\":\""+started.ID+"\"") || !strings.Contains(got, `"data":"ran a.py"`) {
		t.Fatalf("events = %q", got)
	}
}

type countingRunner struct {
	fakeRunner
	mu      sync.Mutex
	stopped []string
}

func (c *countingRunner) StopClient(client string) {
	c.mu.Lock()
	c.stopped = append(c.stopped, client)
	c.mu.Unlock()
}

func TestGonePageStopsItsRuns(t *testing.T) {
	cr := &countingRunner{}
	hub := newPageHub(50*time.Millisecond, cr.StopClient)
	_, release := hub.attach("p1")
	hub.publish("p1", "run", map[string]int{"x": 1})
	time.Sleep(120 * time.Millisecond)
	cr.mu.Lock()
	if len(cr.stopped) != 0 {
		t.Fatal("stopped while connected")
	}
	cr.mu.Unlock()
	release()
	// A quick reconnect keeps it.
	_, release2 := hub.attach("p1")
	time.Sleep(120 * time.Millisecond)
	cr.mu.Lock()
	if len(cr.stopped) != 0 {
		t.Fatal("stopped despite reconnecting")
	}
	cr.mu.Unlock()
	release2()
	time.Sleep(150 * time.Millisecond)
	stopped := func() []string {
		cr.mu.Lock()
		defer cr.mu.Unlock()
		return append([]string(nil), cr.stopped...)
	}
	if got := stopped(); len(got) != 1 || got[0] != "p1" {
		t.Fatalf("stopped = %v", got)
	}
	// A page that started a run but never connects is gone too.
	hub.expect("p2")
	time.Sleep(150 * time.Millisecond)
	if got := stopped(); len(got) != 2 || got[1] != "p2" {
		t.Fatalf("never-connected page kept: %v", got)
	}
}

// newServerWith is newTestServer with a different listen host and public URL.
func newServerWith(t *testing.T, host, public string) *Server {
	t.Helper()
	s, _ := newTestServer(t)
	cfg := s.cfg
	cfg.Host = host
	u, err := address.ParsePublicURL(public)
	if err != nil {
		t.Fatal(err)
	}
	cfg.PublicURL = u
	return New(cfg)
}

func TestRemoteAccess(t *testing.T) {
	exposed := newServerWith(t, "0.0.0.0", "")
	proxied := newServerWith(t, "", "https://milli.example.com")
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

// Milli is open in one place at a time: a second page is refused until it takes over; the
// page that lost it is told, can't change anything, and hands its edits over.
func TestOneEditorAtATime(t *testing.T) {
	s, _ := newTestServer(t)
	claim := func(page string, takeover bool) *httptest.ResponseRecorder {
		return do(t, s, req{method: "POST", path: "/api/v1/pages/" + page + "/claim", body: fmt.Sprintf(`{"takeover":%t}`, takeover)})
	}
	save := func(page string) int {
		return do(t, s, req{method: "PUT", path: "/api/v1/fs/file", body: `{"path":"a.txt","content":"x","baseVersion":""}`, page: page}).Code
	}

	if rec := claim("a", false); rec.Code != 204 {
		t.Fatalf("first claim: %d %s", rec.Code, rec.Body)
	}
	if rec := claim("a", false); rec.Code != 204 {
		t.Fatalf("claiming again: %d", rec.Code)
	}
	if rec := claim("b", false); rec.Code != 409 || errCode(t, rec) != api.CodeOpenElsewhere {
		t.Fatalf("second page: %d %s", rec.Code, rec.Body)
	}
	if got := save("a"); got != 200 {
		t.Fatalf("save by the editor: %d", got)
	}
	if got := save("b"); got != 409 {
		t.Fatalf("save by the other page: %d", got)
	}
	if got := save(""); got != 200 {
		t.Fatalf("save without a page (tray, CLI): %d", got)
	}
	if rec := do(t, s, req{method: "GET", path: "/api/v1/fs/tree", page: "b"}); rec.Code != 200 {
		t.Fatalf("reading from the other page: %d", rec.Code)
	}

	// b takes over: a is told, may still save what it had pending for a moment.
	if rec := claim("b", true); rec.Code != 204 {
		t.Fatalf("takeover: %d %s", rec.Code, rec.Body)
	}
	if got := save("b"); got != 200 {
		t.Fatalf("save after takeover: %d", got)
	}
	if got := save("a"); got != 200 {
		t.Fatalf("pending save right after losing the editor: %d", got)
	}
	if got := save("c"); got != 409 {
		t.Fatalf("save by a third page: %d", got)
	}

	// a hands its unsaved edits over; only the page with the editor collects them, once.
	if rec := do(t, s, req{method: "POST", path: "/api/v1/pages/a/handoff", body: `{"files":[1]}`}); rec.Code != 204 {
		t.Fatalf("handoff: %d %s", rec.Code, rec.Body)
	}
	if rec := do(t, s, req{method: "POST", path: "/api/v1/pages/a/handoffs"}); rec.Code != 409 {
		t.Fatalf("collected by a page without the editor: %d", rec.Code)
	}
	rec := do(t, s, req{method: "POST", path: "/api/v1/pages/b/handoffs"})
	if rec.Code != 200 || strings.TrimSpace(rec.Body.String()) != `[{"files":[1]}]` {
		t.Fatalf("collect: %d %s", rec.Code, rec.Body)
	}
	rec = do(t, s, req{method: "POST", path: "/api/v1/pages/b/handoffs"})
	if strings.TrimSpace(rec.Body.String()) != `[]` {
		t.Fatalf("collected twice: %s", rec.Body)
	}

	// Closing (or reloading) the page frees the editor at once.
	do(t, s, req{method: "POST", path: "/api/v1/pages/b/close"})
	if rec := claim("c", false); rec.Code != 204 {
		t.Fatalf("claim after the editor closed: %d", rec.Code)
	}
}

func TestEditorFreedWhenItsPageIsGone(t *testing.T) {
	hub := newPageHub(30*time.Millisecond, nil)
	if _, ok := hub.claim("a", false); !ok {
		t.Fatal("claim")
	}
	_, release := hub.attach("a")
	if _, ok := hub.claim("b", false); ok {
		t.Fatal("claimed while the editor's page is connected")
	}
	release()
	// Killed without closing: free once its connection has been gone a moment, well
	// before the 10 s a page gets to load and connect.
	if _, ok := hub.claim("b", false); ok {
		t.Fatal("claimed the moment the editor's connection dropped (a reconnect would lose it)")
	}
	time.Sleep(dropWait + 100*time.Millisecond)
	if _, ok := hub.claim("b", false); !ok {
		t.Fatal("editor still held by a page whose connection dropped")
	}
	hub.release("b")
	if _, ok := hub.claim("a", false); !ok {
		t.Fatal("claim")
	}
	_, release = hub.attach("a")
	release()
	time.Sleep(80 * time.Millisecond) // past the grace period: a is gone
	if _, ok := hub.claim("b", false); !ok {
		t.Fatal("editor still held by a page that is gone")
	}
	if !hub.holdEditor("b") || hub.holdEditor("a") {
		t.Fatal("wrong page has the editor")
	}
	hub.release("b")
	if !hub.holdEditor("a") {
		t.Fatal("a page reconnecting while nobody has the editor should take it")
	}
}

func TestTerminals(t *testing.T) {
	sh, err := exec.LookPath("bash")
	if err != nil {
		t.Skip("bash not installed")
	}
	t.Setenv("SHELL", sh)
	base, _ := newTestServer(t)
	cfg := base.cfg
	cfg.Terminals = terminal.NewManager()
	t.Cleanup(cfg.Terminals.Shutdown)
	s := New(cfg)
	srv := httptest.NewServer(s.handler)
	t.Cleanup(srv.Close)

	if rec := do(t, s, req{method: "POST", path: "/api/v1/pages/a/claim", body: `{}`}); rec.Code != 204 {
		t.Fatalf("claim: %d", rec.Code)
	}
	rec := do(t, s, req{method: "POST", path: "/api/v1/terminals", body: `{"cols":80,"rows":24}`, page: "a"})
	if rec.Code != 200 {
		t.Fatalf("new terminal: %d %s", rec.Code, rec.Body)
	}
	var info api.TerminalInfo
	_ = json.Unmarshal(rec.Body.Bytes(), &info)
	if info.ID == "" || info.Title != "bash" {
		t.Fatalf("info = %+v", info)
	}
	if rec := do(t, s, req{method: "POST", path: "/api/v1/terminals", body: `{}`, page: "b"}); rec.Code != 409 {
		t.Fatalf("a page without the editor starts one: %d", rec.Code)
	}
	// Not a WebSocket: answered in JSON, like every API error.
	if rec := do(t, s, req{method: "GET", path: "/api/v1/terminals/" + info.ID + "/connect?page=a"}); rec.Code != http.StatusUpgradeRequired ||
		!strings.Contains(rec.Body.String(), `"upgrade_required"`) || rec.Header().Get("Upgrade") != "websocket" {
		t.Fatalf("plain GET of connect: %d %s", rec.Code, rec.Body)
	}

	dialFrom := func(origin, page string) (*websocket.Conn, int) {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		t.Cleanup(cancel)
		hdr := http.Header{"Cookie": {sessionCookieOf(s).String()}, "Origin": {origin}}
		u := "ws" + strings.TrimPrefix(srv.URL, "http") + "/api/v1/terminals/" + info.ID + "/connect?page=" + page
		c, resp, err := websocket.Dial(ctx, u, &websocket.DialOptions{HTTPHeader: hdr, Host: host})
		if err != nil {
			if resp != nil {
				return nil, resp.StatusCode
			}
			t.Fatal(err)
		}
		return c, 101
	}
	dial := func(page string) (*websocket.Conn, int) { return dialFrom("http://"+host, page) }
	// Another website can't open the terminal through the browser (cross-site WebSocket).
	if _, code := dialFrom("http://evil.example", "a"); code != 403 {
		t.Fatalf("connect from another website: %d", code)
	}
	if _, code := dial("b"); code != 409 {
		t.Fatalf("connect from a page without the editor: %d", code)
	}
	c, code := dial("a")
	if code != 101 {
		t.Fatalf("connect: %d", code)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = c.Write(ctx, websocket.MessageBinary, []byte("echo terminal-$((40+2))\r"))
	var out strings.Builder
	for !strings.Contains(out.String(), "terminal-42") {
		typ, data, err := c.Read(ctx)
		if err != nil {
			t.Fatalf("read: %v (output %q)", err, out.String())
		}
		if typ == websocket.MessageBinary {
			out.Write(data)
		}
	}

	// Another page takes the editor over: this connection is closed, the terminal stays.
	if rec := do(t, s, req{method: "POST", path: "/api/v1/pages/b/claim", body: `{"takeover":true}`}); rec.Code != 204 {
		t.Fatalf("takeover: %d", rec.Code)
	}
	for {
		if _, _, err := c.Read(ctx); err != nil {
			if websocket.CloseStatus(err) != terminal.CloseTaken {
				t.Fatalf("closed with %v", err)
			}
			break
		}
	}
	var list api.TerminalList
	_ = json.Unmarshal(do(t, s, req{method: "GET", path: "/api/v1/terminals"}).Body.Bytes(), &list)
	if len(list.Terminals) != 1 || list.Disabled != "" {
		t.Fatalf("list after takeover: %+v", list)
	}

	// Turned off: the terminals end, and none start.
	st, _ := cfg.Settings.Settings()
	st.Terminal.Enabled = false
	body, _ := json.Marshal(st)
	if rec := do(t, s, req{method: "PUT", path: "/api/v1/settings", body: string(body), page: "b"}); rec.Code != 200 {
		t.Fatalf("settings: %d %s", rec.Code, rec.Body)
	}
	_ = json.Unmarshal(do(t, s, req{method: "GET", path: "/api/v1/terminals"}).Body.Bytes(), &list)
	if !strings.Contains(list.Disabled, "turned off") {
		t.Fatalf("disabled = %q", list.Disabled)
	}
	if rec := do(t, s, req{method: "POST", path: "/api/v1/terminals", body: `{}`, page: "b"}); rec.Code != 403 {
		t.Fatalf("start while off: %d", rec.Code)
	}
	deadline := time.Now().Add(5 * time.Second)
	for len(cfg.Terminals.List()) > 0 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if n := len(cfg.Terminals.List()); n != 0 {
		t.Fatalf("%d terminals still running after turning it off", n)
	}
}

// A browser on another machine (or through a reverse proxy): off until allowed. On this
// machine it works either way.
func TestTerminalsOverRemoteAccess(t *testing.T) {
	if _, err := exec.LookPath("sh"); err != nil {
		t.Skip("no sh")
	}
	t.Setenv("SHELL", "/bin/sh")
	exposed := newServerWith(t, "0.0.0.0", "")
	exposed.cfg.Terminals = terminal.NewManager()
	t.Cleanup(exposed.cfg.Terminals.Shutdown)
	exposed = New(exposed.cfg)
	newTerminal := func(r req) *httptest.ResponseRecorder {
		r.method, r.path, r.body = "POST", "/api/v1/terminals", `{}`
		return do(t, exposed, r)
	}
	for name, r := range map[string]req{
		"another machine":  {remoteAddr: "203.0.113.5:4000"},
		"through a proxy":  {headers: map[string]string{"X-Forwarded-For": "203.0.113.5"}},
		"proxy says HTTPS": {headers: overHTTPSHeaders},
	} {
		if rec := newTerminal(r); rec.Code != 403 || !strings.Contains(rec.Body.String(), "another machine") {
			t.Fatalf("%s, not allowed: %d %s", name, rec.Code, rec.Body)
		}
	}
	if rec := newTerminal(req{}); rec.Code != 200 {
		t.Fatalf("this machine: %d %s", rec.Code, rec.Body)
	}
	st, _ := exposed.cfg.Settings.Settings()
	st.Terminal.AllowRemote = true
	if _, err := exposed.cfg.Settings.SaveSettings(st); err != nil {
		t.Fatal(err)
	}
	if rec := newTerminal(req{remoteAddr: "203.0.113.5:4000"}); rec.Code != 200 {
		t.Fatalf("another machine, allowed: %d %s", rec.Code, rec.Body)
	}
}

// Saving settings closes the terminals only when it turns them (or their use from other
// machines) off, whoever saves: a theme changed in a browser on another machine leaves
// the terminals open here alone.
func TestSavingSettingsKeepsTerminals(t *testing.T) {
	if _, err := exec.LookPath("sh"); err != nil {
		t.Skip("no sh")
	}
	t.Setenv("SHELL", "/bin/sh")
	s := newServerWith(t, "0.0.0.0", "")
	s.cfg.Terminals = terminal.NewManager()
	t.Cleanup(s.cfg.Terminals.Shutdown)
	s = New(s.cfg)
	if rec := do(t, s, req{method: "POST", path: "/api/v1/terminals", body: `{}`}); rec.Code != 200 {
		t.Fatalf("terminal: %d %s", rec.Code, rec.Body)
	}
	save := func(change func(*api.Settings), remote string) {
		t.Helper()
		st, _ := s.cfg.Settings.Settings()
		change(&st)
		body, _ := json.Marshal(st)
		r := req{method: "PUT", path: "/api/v1/settings", body: string(body)}
		if remote != "" {
			r.remoteAddr, r.host, r.origin = remote+":4000", "198.51.100.7:7070", "http://198.51.100.7:7070"
		}
		if rec := do(t, s, r); rec.Code != 200 {
			t.Fatalf("save: %d %s", rec.Code, rec.Body)
		}
	}
	open := func() int { return len(s.cfg.Terminals.List()) }
	// A closed terminal leaves the list once its shell has exited: give it the time.
	stillOpen := func() bool { time.Sleep(500 * time.Millisecond); return open() == 1 }

	save(func(st *api.Settings) { st.Editor.Theme = "light" }, "203.0.113.5")
	if !stillOpen() {
		t.Fatal("a theme saved from another machine closed the terminals")
	}
	save(func(st *api.Settings) { st.Terminal.AllowRemote = true }, "")
	save(func(st *api.Settings) { st.Editor.Theme = "dark" }, "")
	if !stillOpen() {
		t.Fatal("a change that turned nothing off closed the terminals")
	}
	save(func(st *api.Settings) { st.Terminal.AllowRemote = false }, "")
	for deadline := time.Now().Add(5 * time.Second); open() != 0; time.Sleep(20 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("turning off their use from other machines left the terminals open")
		}
	}
}

// A reverse proxy on this machine that adds no forwarding headers (nginx's plain
// proxy_pass): the browser's Host or Origin still shows it isn't on this machine.
func TestTerminalsThroughABareProxy(t *testing.T) {
	if _, err := exec.LookPath("sh"); err != nil {
		t.Skip("no sh")
	}
	t.Setenv("SHELL", "/bin/sh")
	s := newPasswordServer(t)
	cfg := s.cfg
	cfg.PublicURL, _ = address.ParsePublicURL("https://milli.example.com")
	cfg.Terminals = terminal.NewManager()
	t.Cleanup(cfg.Terminals.Shutdown)
	s = New(cfg)
	id := signIn(t, s, "203.0.113.5")
	for name, r := range map[string]req{
		"Host passed on":     {host: "milli.example.com", origin: "https://milli.example.com"},
		"Host rewritten":     {host: "127.0.0.1:7070", origin: "https://milli.example.com"},
		"no Origin, Host on": {host: "milli.example.com"},
	} {
		r.method, r.path, r.body, r.session = "POST", "/api/v1/terminals", `{}`, id
		if rec := do(t, s, r); rec.Code != 403 || !strings.Contains(rec.Body.String(), "another machine") {
			t.Errorf("%s: %d %s", name, rec.Code, rec.Body)
		}
	}
	rec := do(t, s, req{method: "POST", path: "/api/v1/terminals", body: `{}`, session: id, origin: "http://localhost:7070"})
	if rec.Code != 200 {
		t.Errorf("this machine: %d %s", rec.Code, rec.Body)
	}
}

func TestGitEndpoints(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	base, root := newTestServer(t)
	gitDo := func(args ...string) {
		cmd := exec.Command("git", append([]string{"-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"}, args...)...)
		cmd.Dir = root
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	if err := os.WriteFile(filepath.Join(root, "a.py"), []byte("print(1)\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	gitDo("init", "-q")
	gitDo("add", "-A")
	gitDo("commit", "-q", "-m", "x")
	cfg := base.cfg
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	cfg.Git = git.NewTracker(cfg.Workspace.Root, func() bool { return true }, cfg.Workspace.Events, log)
	s := New(cfg)

	_ = os.WriteFile(filepath.Join(root, "a.py"), []byte("print(2)\n"), 0o644)
	_ = os.WriteFile(filepath.Join(root, "b.py"), []byte("new\n"), 0o644)
	var st api.GitStatus
	_ = json.Unmarshal(do(t, s, req{method: "GET", path: "/api/v1/git/status"}).Body.Bytes(), &st)
	if !st.Repo || st.Files["a.py"] != "M" || st.Files["b.py"] != "U" {
		t.Fatalf("status = %+v", st)
	}
	var o api.GitOriginal
	_ = json.Unmarshal(do(t, s, req{method: "GET", path: "/api/v1/git/original?path=a.py"}).Body.Bytes(), &o)
	if !o.Exists || o.Content != "print(1)\n" {
		t.Fatalf("original = %+v", o)
	}
	_ = json.Unmarshal(do(t, s, req{method: "GET", path: "/api/v1/git/original?path=b.py"}).Body.Bytes(), &o)
	if o.Exists {
		t.Fatalf("a new file has no original: %+v", o)
	}
	if rec := do(t, s, req{method: "GET", path: "/api/v1/git/original?path=../x"}); rec.Code != 400 {
		t.Fatalf("outside the folder: %d", rec.Code)
	}
}

// Events taken for a stream that broke are sent again (first) when the page reconnects.
func TestPageEventsRequeued(t *testing.T) {
	hub := newPageHub(time.Minute, nil)
	p, release := hub.attach("p")
	defer release()
	for i := range 3 {
		hub.publish("p", "run", i)
	}
	events := hub.drain(p)
	hub.requeue(p, events[1:]) // the first was sent, then the stream broke
	hub.publish("p", "run", 3)
	var got []string
	for _, e := range hub.drain(p) {
		got = append(got, string(e.data))
	}
	if strings.Join(got, ",") != "1,2,3" {
		t.Fatalf("got %v", got)
	}
}

// A page far behind loses output, never a run's result; a page that is gone gets nothing.
func TestPageQueueBudget(t *testing.T) {
	gone := 0
	hub := newPageHub(time.Minute, func(string) { gone++ })
	p, release := hub.attach("p")
	defer release()
	big := strings.Repeat("x", maxPageQueue/4)
	for range 6 {
		hub.publish("p", "run", api.PageRunEvent{Run: "r", RunEvent: api.RunEvent{Type: api.RunEventOutput, Data: big}})
	}
	hub.publish("p", "run", api.PageRunEvent{Run: "r", RunEvent: api.RunEvent{Type: api.RunEventResult}})
	events := hub.drain(p)
	if len(events) >= 7 || !strings.Contains(string(events[len(events)-1].data), `"result"`) {
		t.Fatalf("%d events, last %.60s", len(events), events[len(events)-1].data)
	}
	hub.publish("nobody", "taken", struct{}{})
	hub.mu.Lock()
	_, known := hub.pages["nobody"]
	hub.mu.Unlock()
	if known {
		t.Fatal("an event brought a page that isn't there into being")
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
	cfg := s.cfg
	cfg.Port = 80
	s80 := New(cfg)
	if rec := do(t, s80, req{method: "GET", path: "/api/v1/languages", host: "localhost"}); rec.Code != http.StatusOK {
		t.Fatalf("port 80 without the port in Host: %d", rec.Code)
	}
}

// Every API error is JSON: a path with another method is a 405 naming the allowed ones,
// an unknown path a 404.
func TestWrongMethodAndPath(t *testing.T) {
	s, _ := newTestServer(t)
	for _, c := range []struct {
		method, path string
		status       int
		code, allow  string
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
	go func() { done <- s.Serve(ctx, ln, nil) }()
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

// GET /fs/file with the version the page has: 304 without the content when it's unchanged.
func TestReadFileNotModified(t *testing.T) {
	s, root := newTestServer(t)
	if err := os.WriteFile(filepath.Join(root, "a.py"), []byte("print(1)\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	rec := do(t, s, req{method: "GET", path: "/api/v1/fs/file?path=a.py"})
	var f api.FileContent
	if err := json.Unmarshal(rec.Body.Bytes(), &f); err != nil || rec.Code != 200 || rec.Header().Get("ETag") != `"`+f.Version+`"` {
		t.Fatalf("read: %d %v %s", rec.Code, rec.Header(), rec.Body)
	}
	rec = do(t, s, req{method: "GET", path: "/api/v1/fs/file?path=a.py", headers: map[string]string{"If-None-Match": `"` + f.Version + `"`}})
	if rec.Code != http.StatusNotModified || rec.Body.Len() != 0 {
		t.Fatalf("unchanged: %d %q", rec.Code, rec.Body.String())
	}
	if err := os.WriteFile(filepath.Join(root, "a.py"), []byte("print(2)\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	rec = do(t, s, req{method: "GET", path: "/api/v1/fs/file?path=a.py", headers: map[string]string{"If-None-Match": `"` + f.Version + `"`}})
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), "print(2)") {
		t.Fatalf("changed: %d %s", rec.Code, rec.Body)
	}
}
