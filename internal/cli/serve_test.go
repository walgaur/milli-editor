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
	store, err := settings.NewStore(t.TempDir(), t.TempDir(), nil)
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
	if _, err := listenAddress(store, serveOptions{host: "my-laptop"}); err == nil {
		t.Error("--host my-laptop: a name other than localhost is refused")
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

	_, _, err = claim(dir, instance.Address{Host: "127.0.0.1", Port: busyPort}, instance.Flags{}, log)
	if err == nil || !strings.Contains(err.Error(), "already in use") || !strings.Contains(err.Error(), "--port") ||
		!strings.Contains(err.Error(), "at 127.0.0.1:") {
		t.Fatalf("busy port: %v", err)
	}
	if _, running := instance.Running(dir); running {
		t.Fatal("the lock was kept after the port failed")
	}

	lock, lns, err := claim(dir, instance.Address{Host: "127.0.0.1", Port: 0}, instance.Flags{}, log)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Release()
	defer lns.Close()
	_, _, err = claim(dir, instance.Address{Host: "127.0.0.1", Port: 0}, instance.Flags{}, log)
	if err == nil || !strings.Contains(err.Error(), "already running") {
		t.Fatalf("second: %v", err)
	}
}
