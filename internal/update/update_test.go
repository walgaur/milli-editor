package update

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

const tick = 5 * time.Millisecond

func writeProgram(t *testing.T, path, content string) {
	t.Helper()
	// Like a package manager: a new file, renamed over the old one (a new inode).
	tmp := path + ".new"
	if err := os.WriteFile(tmp, []byte(content), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(tmp, path); err != nil {
		t.Fatal(err)
	}
}

func startWatch(t *testing.T, exe string) <-chan struct{} {
	t.Helper()
	self, err := os.Stat(exe)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	return watch(ctx, exe, tick, func() (os.FileInfo, error) { return self, nil })
}

func reported(ch <-chan struct{}, within time.Duration) bool {
	select {
	case <-ch:
		return true
	case <-time.After(within):
		return false
	}
}

func TestReplacedProgramIsReported(t *testing.T) {
	exe := filepath.Join(t.TempDir(), "milli")
	writeProgram(t, exe, "old")
	ch := startWatch(t, exe)
	if reported(ch, 10*tick) {
		t.Fatal("reported before anything changed")
	}
	writeProgram(t, exe, "new version")
	if !reported(ch, time.Second) {
		t.Fatal("a replaced program wasn't reported")
	}
}

func TestMissingOrNotRunnableIsNotReported(t *testing.T) {
	exe := filepath.Join(t.TempDir(), "milli")
	writeProgram(t, exe, "old")
	ch := startWatch(t, exe)

	if err := os.Remove(exe); err != nil { // uninstalled, or in the middle of an upgrade
		t.Fatal(err)
	}
	if reported(ch, 10*tick) {
		t.Fatal("a missing program was reported")
	}
	if err := os.WriteFile(exe, []byte("not a program"), 0o644); err != nil {
		t.Fatal(err)
	}
	if reported(ch, 10*tick) {
		t.Fatal("a file that can't run was reported")
	}
}
