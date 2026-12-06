package instance

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"milli/internal/settings"
)

func TestOneServerPerDir(t *testing.T) {
	dir := t.TempDir()
	if _, running := Running(dir); running {
		t.Fatal("Running before anything started")
	}

	first, err := Acquire(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := first.Record(Info{Port: 7070}); err != nil {
		t.Fatal(err)
	}

	info, running := Running(dir)
	if !running || info.Port != 7070 || info.PID != os.Getpid() {
		t.Fatalf("Running = %+v, %v; want port 7070, our pid, true", info, running)
	}

	_, err = Acquire(dir)
	var re *RunningError
	if !errors.As(err, &re) {
		t.Fatalf("second Acquire: err = %v, want *RunningError", err)
	}
	if re.Info.Port != 7070 {
		t.Errorf("RunningError.Info = %+v, want port 7070", re.Info)
	}

	first.Release()
	if _, running := Running(dir); running {
		t.Error("Running after Release")
	}
	again, err := Acquire(dir)
	if err != nil {
		t.Fatalf("Acquire after Release: %v", err)
	}
	again.Release()
}

func TestRunningBeforeRecord(t *testing.T) {
	dir := t.TempDir()
	l, err := Acquire(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer l.Release()
	info, running := Running(dir)
	if !running || info != (Info{}) {
		t.Fatalf("Running = %+v, %v; want zero info, true", info, running)
	}
	if got := (&RunningError{}).Error(); got != "already running" {
		t.Errorf("Error() = %q", got)
	}
}

// Someone looking at the lock (the tray does every few seconds) doesn't stop a server
// from starting, and a long public URL is read back whole.
func TestLookingDoesNotBlock(t *testing.T) {
	dir := t.TempDir()
	f, err := os.OpenFile(filepath.Join(dir, fileName), os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_SH); err != nil {
		t.Fatal(err)
	}
	go func() {
		time.Sleep(50 * time.Millisecond)
		_ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
		f.Close()
	}()
	l, err := Acquire(dir)
	if err != nil {
		t.Fatalf("Acquire while someone looked: %v", err)
	}
	defer l.Release()
	long := "https://" + strings.Repeat("a", 500) + ".example.com/"
	if err := l.Record(Info{Port: 7070, PublicURL: long}); err != nil {
		t.Fatal(err)
	}
	if info, _ := Running(dir); info.PublicURL != long {
		t.Fatalf("public URL read back as %q", info.PublicURL)
	}
}

func TestWhere(t *testing.T) {
	dir := t.TempDir()
	cfg := settings.Config{Port: 7070, PublicURL: "https://milli.example.com"}
	a := Where(dir, cfg)
	if a.Running || a.Host != "127.0.0.1" || a.Port != 7070 || a.Public == nil {
		t.Fatalf("stopped: %+v", a)
	}
	l, err := Acquire(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer l.Release()
	if a := Where(dir, cfg); !a.Running || a.Port != 7070 {
		t.Fatalf("running, nothing recorded yet: %+v", a)
	}
	if err := l.Record(Info{Port: 8080, Host: "0.0.0.0"}); err != nil {
		t.Fatal(err)
	}
	if a := Where(dir, cfg); !a.Running || a.Port != 8080 || a.Host != "0.0.0.0" || a.Public != nil {
		t.Fatalf("running with flags: %+v", a)
	}
}
