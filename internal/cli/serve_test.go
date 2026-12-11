package cli

import (
	"log/slog"
	"net"
	"strings"
	"testing"

	"milli/internal/instance"
	"milli/internal/settings"
)

func TestListenAddress(t *testing.T) {
	store, err := settings.NewStore(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.UpdateConfig(func(c *settings.Config) error {
		c.Port, c.Host, c.PublicURL = 8080, "0.0.0.0", "https://milli.example.com"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	at, err := listenAddress(store, serveOptions{})
	if err != nil || at.Port != 8080 || at.Host != "0.0.0.0" || at.Public == nil {
		t.Fatalf("from config.toml: %+v %v", at, err)
	}
	at, err = listenAddress(store, serveOptions{port: 9090, host: "127.0.0.1"})
	if err != nil || at.Port != 9090 || at.Host != "127.0.0.1" {
		t.Fatalf("flags win: %+v %v", at, err)
	}
	for _, p := range []int{-1, 70000} {
		if _, err := listenAddress(store, serveOptions{port: p}); err == nil || !strings.Contains(err.Error(), "1 to 65535") {
			t.Errorf("--port %d: %v", p, err)
		}
	}

	// The mode: config.toml's, else --mode.
	if at.PublicMode {
		t.Error("public mode without asking for it")
	}
	_ = store.UpdateConfig(func(c *settings.Config) error { c.Mode = settings.ModePublic; return nil })
	if at, _ := listenAddress(store, serveOptions{}); !at.PublicMode || len(at.Links("tok")) == 0 || strings.Contains(at.Links("tok")[0], "tok") {
		t.Errorf("public mode from config.toml: %+v (links %v)", at, at.Links("tok"))
	}
	if at, _ := listenAddress(store, serveOptions{mode: "private"}); at.PublicMode {
		t.Error("--mode private doesn't win")
	}
	if _, err := listenAddress(store, serveOptions{mode: "open"}); err == nil {
		t.Error("--mode open accepted")
	}
}

// claim: one Milli per user (the second is told where the first is), and a busy port is
// an error that names another one, with the lock let go.
func TestClaim(t *testing.T) {
	dir := t.TempDir()
	log := slog.New(slog.DiscardHandler)
	busy, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer busy.Close()
	busyPort := busy.Addr().(*net.TCPAddr).Port

	_, _, err = claim(dir, instance.Address{Host: "127.0.0.1", Port: busyPort}, "tok", log)
	if err == nil || !strings.Contains(err.Error(), "already in use") || !strings.Contains(err.Error(), "--port") {
		t.Fatalf("busy port: %v", err)
	}
	if _, running := instance.Running(dir); running {
		t.Fatal("the lock was kept after the port failed")
	}

	lock, ln, err := claim(dir, instance.Address{Host: "127.0.0.1", Port: 0}, "tok", log)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Release()
	defer ln.Close()
	_, _, err = claim(dir, instance.Address{Host: "127.0.0.1", Port: 0}, "tok", log)
	if err == nil || !strings.Contains(err.Error(), "already running") {
		t.Fatalf("second: %v", err)
	}
}
