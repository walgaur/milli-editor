package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"milli/internal/address"
	"milli/internal/api"
	"milli/internal/terminal"
	"milli/internal/testenv"
)

func TestTerminals(t *testing.T) {
	sh, err := exec.LookPath("bash")
	if err != nil {
		testenv.Need(t, "bash", "bash not installed")
	}
	t.Setenv("SHELL", sh)
	base, _ := newTestServer(t)
	cfg := base.cfg
	cfg.Terminals = terminal.NewManager(nil)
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
			if websocket.CloseStatus(err) != api.TerminalTaken {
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
		testenv.Need(t, "sh", "no sh")
	}
	t.Setenv("SHELL", "/bin/sh")
	exposed := newServerWith(t, "")
	exposed.cfg.Terminals = terminal.NewManager(nil)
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
		testenv.Need(t, "sh", "no sh")
	}
	t.Setenv("SHELL", "/bin/sh")
	s := newServerWith(t, "")
	s.cfg.Terminals = terminal.NewManager(nil)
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
		testenv.Need(t, "sh", "no sh")
	}
	t.Setenv("SHELL", "/bin/sh")
	s := newPasswordServer(t)
	cfg := s.cfg
	cfg.PublicURL, _ = address.ParsePublicURL("https://milli.example.com")
	cfg.Terminals = terminal.NewManager(nil)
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
