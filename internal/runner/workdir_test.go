package runner

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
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
