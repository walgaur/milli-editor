package tray

import (
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"milli/internal/api"
	"milli/internal/instance"
	"milli/internal/settings"
)

// The tray finds a running Milli through its lock file and asks its API with the token.
func TestMilliState(t *testing.T) {
	store, err := settings.NewStore(t.TempDir(), t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	token, err := store.Token()
	if err != nil {
		t.Fatal(err)
	}
	m := NewMilli(store, "milli")
	if st := m.State(); st.Running {
		t.Fatalf("nothing runs, yet %+v", st)
	}

	var stopped string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if c, err := r.Cookie(api.TokenCookie); err != nil || c.Value != token {
			http.Error(w, "no token", http.StatusUnauthorized)
			return
		}
		switch r.Method + " " + r.URL.Path {
		case "GET /api/v1/runs":
			_, _ = w.Write([]byte(`{"runs":[{"id":"r1","file":"a.py","folder":"/w","phase":"running","startedAt":1}]}`))
		case "POST /api/v1/run/r1/stop":
			stopped = "r1"
			w.WriteHeader(http.StatusNoContent)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	_, portText, _ := net.SplitHostPort(srv.Listener.Addr().String())
	port, _ := strconv.Atoi(portText)

	lock, err := instance.Acquire(store.Dir())
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Release()
	if err := lock.Record(instance.Info{Port: port}); err != nil {
		t.Fatal(err)
	}
	st := m.State()
	if !st.Running || st.Port != port || len(st.Runs) != 1 || st.Runs[0].File != "a.py" || st.Link == "" {
		t.Fatalf("state: %+v", st)
	}
	if err := m.StopRun("r1"); err != nil || stopped != "r1" {
		t.Fatalf("StopRun: %v (stopped %q)", err, stopped)
	}
	if err := m.StopRun("ended-by-itself"); err != nil {
		t.Fatalf("stopping a program that has just ended: %v", err)
	}
}

func TestAPIBase(t *testing.T) {
	for host, want := range map[string]string{
		"127.0.0.1": "http://127.0.0.1:7070",
		"0.0.0.0":   "http://127.0.0.1:7070",
		"::":        "http://127.0.0.1:7070",
		"10.0.0.5":  "http://10.0.0.5:7070", // listening on that address only
		"[fd00::1]": "http://[fd00::1]:7070",
		"::1":       "http://[::1]:7070", // loopback, but only that one
		"localhost": "http://127.0.0.1:7070",
	} {
		if got := apiBase(instance.Address{Host: host, Port: 7070}); got != want {
			t.Errorf("apiBase(%s) = %s, want %s", host, got, want)
		}
	}
}

// A Milli the tray started that stopped at once: the tray shows its error.
func TestServeError(t *testing.T) {
	p := filepath.Join(t.TempDir(), "serve.log")
	write := func(s string) {
		if err := os.WriteFile(p, []byte(s), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write("time=… level=INFO msg=hello\nmilli: port 7070 is already in use by another program.\nStart milli on another port\n")
	if got := serveError(p); got != "port 7070 is already in use by another program." {
		t.Errorf("got %q", got)
	}
	write("panic: oops\n")
	if got := serveError(p); got != "panic: oops" {
		t.Errorf("got %q", got)
	}
	write("")
	if got := serveError(p); got != "Milli stopped as soon as it started" {
		t.Errorf("got %q", got)
	}
}

// A child nothing waits for (the server the tray started before it restarted in place) is
// reaped when it ends, not left a zombie.
func TestReapIfMine(t *testing.T) {
	cmd := exec.Command("sleep", "0.2")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	pid := cmd.Process.Pid
	if got := parentOf(pid); got != os.Getpid() {
		t.Fatalf("parentOf(child) = %d, want %d", got, os.Getpid())
	}
	if parentOf(os.Getpid()) == os.Getpid() || parentOf(-1) != 0 {
		t.Fatal("parentOf is wrong for others")
	}
	reapIfMine(pid)
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		if _, err := os.Stat(fmt.Sprintf("/proc/%d", pid)); os.IsNotExist(err) {
			return // gone: reaped
		}
		if time.Now().After(deadline) {
			t.Fatal("the child is still there (a zombie)")
		}
	}
}

// Starting again keeps the last run's log as serve.log.1 (it may say why that one stopped).
func TestKeepLastLog(t *testing.T) {
	log := filepath.Join(t.TempDir(), "serve.log")
	keepLastLog(log) // none yet
	if err := os.WriteFile(log, []byte("panic: the last run\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	keepLastLog(log)
	if data, _ := os.ReadFile(log + ".1"); string(data) != "panic: the last run\n" {
		t.Fatalf("serve.log.1 = %q", data)
	}
	if _, err := os.Stat(log); !os.IsNotExist(err) {
		t.Fatal("serve.log is still there")
	}
}
