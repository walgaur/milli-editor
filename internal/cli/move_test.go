package cli

import (
	"net"
	"strconv"
	"strings"
	"testing"

	"milli/internal/address"
	"milli/internal/instance"
	"milli/internal/settings"
)

// runningMilli holds the lock in dir and listens on host, as `milli serve` does; flags are
// those it was started with. It returns its port.
func runningMilli(t *testing.T, dir, host string, flags instance.Flags) int {
	t.Helper()
	lock, err := instance.Acquire(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(lock.Release)
	lns, err := address.Listen(host, 0)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(lns.Close)
	if err := lock.Record(instance.Info{Host: host, Port: lns.Port(), Flags: flags}); err != nil {
		t.Fatal(err)
	}
	return lns.Port()
}

// busyPort is a port another program has on 127.0.0.1.
func busyPort(t *testing.T) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	return ln.Addr().(*net.TCPAddr).Port
}

func TestCanMove(t *testing.T) {
	const notHere = "192.0.2.1" // a documentation address: no machine has it
	busy := busyPort(t)
	dir := t.TempDir()
	if err := canMove(dir, settings.Config{Port: busy}); err != nil {
		t.Fatalf("nothing runs, so nothing can be lost: %v", err)
	}
	own := runningMilli(t, dir, "127.0.0.1", instance.Flags{})
	free := address.FreePort("127.0.0.1", own)
	for name, tc := range map[string]struct {
		cfg  settings.Config
		want string // in the error; "" = allowed
	}{
		"a free port":                  {settings.Config{Port: free}, ""},
		"a busy port":                  {settings.Config{Port: busy}, "already in use"},
		"every network, its own port":  {settings.Config{Host: "0.0.0.0", Port: own}, ""},
		"every network, a busy port":   {settings.Config{Host: "0.0.0.0", Port: busy}, "already in use"},
		"not this machine's":           {settings.Config{Host: notHere, Port: own}, "not an address of this machine"},
		"not this machine's, new port": {settings.Config{Host: notHere, Port: free}, "not an address of this machine"},
	} {
		err := canMove(dir, tc.cfg)
		if tc.want == "" && err != nil || tc.want != "" && (err == nil || !strings.Contains(err.Error(), tc.want)) {
			t.Errorf("%s: %v, want %q", name, err, tc.want)
		}
	}
}

// What's busy on Milli's own port is Milli itself, unless it's an address Milli isn't on.
func TestOwnSocket(t *testing.T) {
	for _, tc := range []struct {
		host, busy string
		want       bool
	}{
		{"127.0.0.1", "0.0.0.0:7070", true},
		{"127.0.0.1", "[::1]:7070", true},
		{"0.0.0.0", "127.0.0.1:7070", true},
		{"127.0.0.1", "192.168.1.5:7070", false},
		{"192.168.1.5", "127.0.0.1:7070", false},
		{"192.168.1.5", "192.168.1.5:7070", true},
	} {
		if got := ownSocket(tc.host, tc.busy); got != tc.want {
			t.Errorf("ownSocket(%q, %q) = %v", tc.host, tc.busy, got)
		}
	}
}

// Changing to a busy port is refused before anything is saved or restarted.
func TestConfigSetBusyPortIsRefused(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	store := settingsStore(t)
	own := runningMilli(t, store.Dir(), "127.0.0.1", instance.Flags{})
	if err := store.UpdateConfig(func(c *settings.Config) error { c.Port = own; return nil }); err != nil {
		t.Fatal(err)
	}
	_, err := runCLI(t, "config", "set", "port", strconv.Itoa(busyPort(t)))
	if err == nil || !strings.Contains(err.Error(), "already in use") || !strings.Contains(err.Error(), "Nothing was changed") {
		t.Fatalf("got %v", err)
	}
	if cfg, err := settingsStore(t).Config(); err != nil || cfg.Port != own {
		t.Fatalf("port %d, %v; want %d as before", cfg.Port, err, own)
	}
}

// `milli setup` asks again instead.
func TestSetupAsksAgainForABusyPort(t *testing.T) {
	store := testStore(t)
	own := runningMilli(t, store.Dir(), "127.0.0.1", instance.Flags{})
	p, out := answering("1", strconv.Itoa(busyPort(t)), strconv.Itoa(own), "", "", "", "")
	ans := setupAnswers{host: "127.0.0.1", port: own}
	err := askWhere(p, &ans, func(host string, port int) error {
		return canMove(store.Dir(), settings.Config{Host: host, Port: port})
	})
	if err != nil || ans.port != own || !strings.Contains(out.String(), "already in use") {
		t.Fatalf("port %d, %v\n%s", ans.port, err, out)
	}
}

// Started with --port, Milli would come back on the same port: it isn't restarted (that
// would stop its programs for nothing), and the command says what decides.
func TestFlagsDecideOverConfig(t *testing.T) {
	dir := t.TempDir()
	own := runningMilli(t, dir, "127.0.0.1", instance.Flags{Port: true})
	cfg := settings.Config{Port: busyPort(t)}
	if err := canMove(dir, cfg); err != nil {
		t.Fatalf("it doesn't move: %v", err)
	}
	signals, stop := listenForRestart() // this process is "Milli": a restart would signal it
	defer stop()
	var out strings.Builder
	useConfig(dir, cfg, &out)
	if !strings.Contains(out.String(), "--port "+strconv.Itoa(own)) || strings.Contains(out.String(), "Restarting") {
		t.Errorf("said:\n%s", out.String())
	}
	select {
	case <-signals:
		t.Error("restarted")
	default:
	}
	next, ignored := nextAddress(instance.Info{Host: "127.0.0.1", Port: own, Flags: instance.Flags{Port: true}},
		settings.Config{Host: "0.0.0.0", Port: cfg.Port})
	if next.Port != own || next.Host != "0.0.0.0" || len(ignored) != 1 {
		t.Errorf("next %+v, ignored %v", next, ignored)
	}
}
