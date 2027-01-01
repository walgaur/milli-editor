package cli

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"milli/internal/api"
)

// The whole of Milli, as an upgrade goes: version 1 runs, its program file is replaced, and
// version 2 takes its place in the same process, with the browser still signed in and the
// temporary files still there. A normal stop then deletes those.
func TestUpgrade(t *testing.T) {
	if testing.Short() {
		t.Skip("builds Milli twice and waits for it to notice")
	}
	dir := t.TempDir()
	exe, next := filepath.Join(dir, "milli"), filepath.Join(dir, "milli-next")
	buildMilli(t, exe, "v1.0.0-test")
	buildMilli(t, next, "v2.0.0-test")

	// Folders of its own, and no systemd or D-Bus session: nothing of the real user's.
	env := []string{"PATH=" + os.Getenv("PATH"), "SHELL=/bin/sh"}
	for name, sub := range map[string]string{
		"HOME": "home", "XDG_CONFIG_HOME": "home/config", "XDG_STATE_HOME": "home/state",
		"XDG_DATA_HOME": "home/data", "XDG_CACHE_HOME": "home/cache", "TMPDIR": "tmp",
	} {
		p := filepath.Join(dir, sub)
		if err := os.MkdirAll(p, 0o700); err != nil {
			t.Fatal(err)
		}
		env = append(env, name+"="+p)
	}
	setup := exec.Command(exe, "setup", "--defaults")
	setup.Env = env
	if out, err := setup.CombinedOutput(); err != nil {
		t.Fatalf("milli setup: %v\n%s", err, out)
	}

	logFile, err := os.Create(filepath.Join(dir, "log"))
	if err != nil {
		t.Fatal(err)
	}
	defer logFile.Close()
	port := freePort(t)
	server := exec.Command(exe, "serve", "--port", strconv.Itoa(port))
	server.Env, server.Stdout, server.Stderr = env, logFile, logFile
	if err := server.Start(); err != nil {
		t.Fatal(err)
	}
	ended := make(chan error, 1)
	go func() { ended <- server.Wait() }()
	t.Cleanup(func() {
		_ = server.Process.Kill()
		if t.Failed() {
			log, _ := os.ReadFile(logFile.Name())
			t.Logf("its log:\n%s", log)
		}
	})

	jar, _ := cookiejar.New(nil)
	m := &milliClient{origin: fmt.Sprintf("http://localhost:%d", port), http: &http.Client{Jar: jar, Timeout: 5 * time.Second}}
	m.waitForVersion(t, "", 15*time.Second) // it answers: not signed in yet
	m.must(t, "POST", "/session", api.SignInRequest{}, nil)
	m.waitForVersion(t, "v1.0.0-test", time.Second)
	var ws api.Workspace
	m.must(t, "PUT", "/workspace", api.OpenWorkspaceRequest{Temporary: true}, &ws)
	m.must(t, "POST", "/fs/file", api.PathRequest{Path: "kept.py"}, nil)
	kept := filepath.Join(ws.Root, "kept.py")
	if _, err := os.Stat(kept); err != nil || !strings.HasPrefix(kept, dir) {
		t.Fatalf("the temporary file: %s, %v", kept, err)
	}
	cookie := m.session(t)

	// As a package manager does it: the new file, renamed over the old one.
	if err := os.Rename(next, exe); err != nil {
		t.Fatal(err)
	}
	m.waitForVersion(t, "v2.0.0-test", 30*time.Second) // signed in, or it wouldn't tell

	select {
	case err := <-ended:
		t.Fatalf("the process ended: %v", err)
	default: // the same process
	}
	if m.session(t) != cookie {
		t.Error("the session changed")
	}
	var now api.Workspace
	m.must(t, "GET", "/workspace", nil, &now)
	if now.Root != ws.Root || !now.Temporary {
		t.Errorf("open now: %+v, before: %+v", now, ws)
	}
	if _, err := os.Stat(kept); err != nil {
		t.Errorf("the temporary file is gone: %v", err)
	}

	if err := server.Process.Signal(syscall.SIGTERM); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-ended:
		if err != nil {
			t.Errorf("stopping: %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("it didn't stop")
	}
	if _, err := os.Stat(ws.Root); !os.IsNotExist(err) {
		t.Errorf("the temporary files outlived a normal stop: %v", err)
	}
}

func buildMilli(t *testing.T, out, version string) {
	t.Helper()
	build := exec.Command("go", "build", "-ldflags", "-X main.version="+version, "-o", out, "milli/cmd/milli")
	build.Env = append(os.Environ(), "CGO_ENABLED=0")
	if msg, err := build.CombinedOutput(); err != nil {
		t.Fatalf("building %s: %v\n%s", version, err, msg)
	}
}

func freePort(t *testing.T) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	return ln.Addr().(*net.TCPAddr).Port
}

// milliClient is a browser, as far as the API can tell.
type milliClient struct {
	origin string
	http   *http.Client
}

// call sends a request and returns its status; into (if any) gets the answer.
func (m *milliClient) call(method, path string, body, into any) (int, error) {
	var send io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return 0, err
		}
		send = bytes.NewReader(data)
	}
	req, err := http.NewRequest(method, m.origin+api.Prefix+path, send)
	if err != nil {
		return 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", m.origin)
	res, err := m.http.Do(req)
	if err != nil {
		return 0, err
	}
	defer res.Body.Close()
	data, err := io.ReadAll(res.Body)
	if err != nil {
		return 0, err
	}
	if res.StatusCode >= 300 {
		return res.StatusCode, fmt.Errorf("%s %s: %s %s", method, path, res.Status, data)
	}
	if into == nil {
		return res.StatusCode, nil
	}
	return res.StatusCode, json.Unmarshal(data, into)
}

func (m *milliClient) must(t *testing.T, method, path string, body, into any) {
	t.Helper()
	if _, err := m.call(method, path, body, into); err != nil {
		t.Fatal(err)
	}
}

// waitForVersion waits until this version answers ("": any, which refuses a browser that
// isn't signed in). Being refused when a version is expected fails the test at once.
func (m *milliClient) waitForVersion(t *testing.T, version string, most time.Duration) {
	t.Helper()
	var about api.About
	var status int
	var err error
	for end := time.Now().Add(most); time.Now().Before(end); time.Sleep(100 * time.Millisecond) {
		status, err = m.call("GET", "/about", nil, &about)
		switch {
		case status == http.StatusUnauthorized && version == "", err == nil && about.Version == version:
			return
		case status == http.StatusUnauthorized:
			t.Fatalf("signed out while waiting for %s", version)
		}
	}
	t.Fatalf("waited %v for version %q: status %d, version %q, %v", most, version, status, about.Version, err)
}

func (m *milliClient) session(t *testing.T) string {
	t.Helper()
	u, err := url.Parse(m.origin)
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range m.http.Jar.Cookies(u) {
		if c.Name == api.SessionCookieHTTP {
			return c.Value
		}
	}
	t.Fatal("no session cookie")
	return ""
}
