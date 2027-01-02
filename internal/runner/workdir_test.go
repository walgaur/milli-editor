package runner

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"

	"milli/internal/fsutil"
)

func TestRunsRoot(t *testing.T) {
	tmp := t.TempDir()
	t.Setenv("TMPDIR", tmp)
	want := filepath.Join(tmp, "milli-runs-"+strconv.Itoa(os.Getuid()))

	// First start: a private folder named after the user.
	dir, err := runsRoot()
	if err != nil || dir != want {
		t.Fatalf("runsRoot() = %q, %v; want %q", dir, err, want)
	}
	if info, _ := os.Stat(dir); info.Mode().Perm() != 0o700 {
		t.Fatalf("mode %v", info.Mode().Perm())
	}

	// Next start: the same folder, emptied.
	if err := os.WriteFile(filepath.Join(dir, "leftover"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if dir, err = runsRoot(); err != nil || dir != want {
		t.Fatalf("again: %q, %v", dir, err)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("leftovers kept: %v", entries)
	}

	// Also of what a program closed to everybody, itself included.
	locked := filepath.Join(dir, "run-1", "locked")
	if err := os.MkdirAll(filepath.Join(locked, "in"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(locked, 0); err != nil {
		t.Fatal(err)
	}
	if dir, err = runsRoot(); err != nil || dir != want {
		t.Fatalf("with a locked folder: %q, %v", dir, err)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("locked folder kept: %v", entries)
	}

	// A folder others can write to (or a symlink in its place) is never used.
	if err := os.Chmod(want, 0o777); err != nil {
		t.Fatal(err)
	}
	if dir, err = runsRoot(); err != nil || dir == want || !strings.HasPrefix(filepath.Base(dir), "milli-runs-") {
		t.Fatalf("open folder: got %q, %v", dir, err)
	}
	if err := os.RemoveAll(want); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(t.TempDir(), want); err != nil {
		t.Fatal(err)
	}
	if dir, err = runsRoot(); err != nil || dir == want {
		t.Fatalf("symlink: got %q, %v", dir, err)
	}
}

// A cleaner of /tmp may delete the runs folder while Milli runs, and another user could put
// theirs in its place: the next run gets a private one again.
func TestRunsFolderComesBack(t *testing.T) {
	t.Setenv("TMPDIR", t.TempDir())
	var f runsFolder
	if err := f.open(); err != nil {
		t.Fatal(err)
	}
	want := f.dir
	newRun := func() string {
		t.Helper()
		dir, err := f.newRun()
		if err != nil {
			t.Fatal(err)
		}
		if !fsutil.Private(filepath.Dir(dir)) {
			t.Fatalf("%s isn't private", filepath.Dir(dir))
		}
		return dir
	}
	first := newRun()
	if second := newRun(); filepath.Dir(second) != want {
		t.Fatalf("moved to %s", second)
	}
	if _, err := os.Stat(first); err != nil {
		t.Fatalf("a run emptied the folder: %v", err)
	}

	if err := os.RemoveAll(want); err != nil {
		t.Fatal(err)
	}
	if dir := newRun(); filepath.Dir(dir) != want {
		t.Fatalf("made again at %s, want %s", dir, want)
	}

	if err := os.Chmod(want, 0o777); err != nil {
		t.Fatal(err)
	}
	if dir := newRun(); filepath.Dir(dir) == want {
		t.Fatal("used a folder that's open to everybody")
	}
}

// The system's cleaner of /tmp takes an exclusive lock on a folder before it looks inside.
func TestRunsFolderIsLocked(t *testing.T) {
	t.Setenv("TMPDIR", t.TempDir())
	var f runsFolder
	if err := f.open(); err != nil {
		t.Fatal(err)
	}
	other, err := os.Open(f.dir)
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	if err := syscall.Flock(int(other.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err == nil {
		t.Fatal("the runs folder isn't locked")
	}
}
