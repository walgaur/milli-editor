package git

import (
	"context"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"milli/internal/api"
)

func needGit(t *testing.T) {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
}

func gitIn(t *testing.T, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=main", "-c", "commit.gpgsign=false"}, args...)...)
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
}

func write(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

// newRepo makes a repository with a few committed files.
func newRepo(t *testing.T) string {
	t.Helper()
	needGit(t)
	dir, _ := filepath.EvalSymlinks(t.TempDir())
	gitIn(t, dir, "init", "-q")
	write(t, filepath.Join(dir, "main.cpp"), "int main() {\n  return 0;\n}\n")
	write(t, filepath.Join(dir, "old.py"), "print('old')\n")
	write(t, filepath.Join(dir, "gone.txt"), "bye\n")
	write(t, filepath.Join(dir, "same.txt"), "same\n")
	write(t, filepath.Join(dir, "sub", "a.c"), "int a;\n")
	write(t, filepath.Join(dir, "bin.dat"), "a\x00b")
	gitIn(t, dir, "add", "-A")
	gitIn(t, dir, "commit", "-q", "-m", "first")
	return dir
}

func TestStatus(t *testing.T) {
	dir := newRepo(t)
	write(t, filepath.Join(dir, "main.cpp"), "int main() {\n  return 1;\n}\n")
	write(t, filepath.Join(dir, "new.txt"), "new\n")
	write(t, filepath.Join(dir, "fresh", "x.c"), "x\n")
	write(t, filepath.Join(dir, "added.h"), "h\n")
	gitIn(t, dir, "add", "added.h")
	os.Remove(filepath.Join(dir, "gone.txt"))
	gitIn(t, dir, "mv", "old.py", "renamed.py")
	write(t, filepath.Join(dir, "sub", "a.c"), "int a = 1;\n")

	repo, err := Find(context.Background(), dir)
	if err != nil || repo == nil {
		t.Fatalf("find: %v %v", repo, err)
	}
	got, err := repo.Status(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]Change{
		"main.cpp":   {Code: Modified},
		"new.txt":    {Code: Untracked},
		"fresh/":     {Code: Untracked},
		"added.h":    {Code: Added},
		"gone.txt":   {Code: Deleted},
		"renamed.py": {Code: Renamed, From: "old.py"},
		"sub/a.c":    {Code: Modified},
	}
	if len(got) != len(want) {
		t.Errorf("status = %v", got)
	}
	for p, c := range want {
		if got[p] != c {
			t.Errorf("%s: %+v, want %+v (all: %v)", p, got[p], c, got)
		}
	}

	// What files were in the last commit.
	o, err := repo.Original(context.Background(), "main.cpp")
	if err != nil || !o.Exists || string(o.Content) != "int main() {\n  return 0;\n}\n" {
		t.Errorf("original main.cpp: %+v %v", o, err)
	}
	if o, _ := repo.Original(context.Background(), "new.txt"); o.Exists {
		t.Error("a new file has no original")
	}
	if o, _ := repo.Original(context.Background(), "bin.dat"); !o.Binary {
		t.Error("binary not noticed")
	}
	if _, err := repo.Original(context.Background(), "../etc/passwd"); err == nil {
		t.Error("a path outside the folder is refused")
	}
}

// The open folder may be a folder inside a repository: paths are relative to it, and
// changes elsewhere in the repository don't show.
func TestStatusInSubfolder(t *testing.T) {
	dir := newRepo(t)
	write(t, filepath.Join(dir, "main.cpp"), "changed\n")
	write(t, filepath.Join(dir, "sub", "a.c"), "changed\n")
	write(t, filepath.Join(dir, "sub", "b.c"), "new\n")
	repo, err := Find(context.Background(), filepath.Join(dir, "sub"))
	if err != nil || repo == nil || repo.Prefix != "sub/" {
		t.Fatalf("find: %+v %v", repo, err)
	}
	got, _ := repo.Status(context.Background())
	if len(got) != 2 || got["a.c"].Code != Modified || got["b.c"].Code != Untracked {
		t.Fatalf("status = %v", got)
	}
	if o, _ := repo.Original(context.Background(), "a.c"); string(o.Content) != "int a;\n" {
		t.Fatalf("original = %q", o.Content)
	}
}

func TestNotARepository(t *testing.T) {
	needGit(t)
	dir := t.TempDir()
	if repo, err := Find(context.Background(), dir); repo != nil || err != nil {
		t.Fatalf("plain folder: %v %v", repo, err)
	}
}

// The tracker tells about changes: an edit, and a commit made outside milli (no file
// event for it: git's own files change).
func TestTracker(t *testing.T) {
	dir := newRepo(t)
	events := make(chan api.FSEvent)
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	tr := NewTracker(func() string { return dir }, func() bool { return true }, func() (<-chan api.FSEvent, func()) { return events, func() {} }, log)
	ch, stop := tr.Subscribe()
	defer stop()
	wait := func(what string, ok func(api.GitStatus) bool) {
		t.Helper()
		deadline := time.After(10 * time.Second)
		for {
			select {
			case st := <-ch:
				if ok(st) {
					return
				}
			case <-deadline:
				t.Fatalf("waiting for %s; last %+v", what, tr.Status())
			}
		}
	}
	wait("a clean repository", func(s api.GitStatus) bool { return s.Repo && len(s.Files) == 0 })

	write(t, filepath.Join(dir, "main.cpp"), "edited\n")
	events <- api.FSEvent{Type: "change", Path: "main.cpp"}
	wait("the edit", func(s api.GitStatus) bool { return s.Files["main.cpp"] == Modified })

	gitIn(t, dir, "commit", "-q", "-am", "second")
	wait("the commit to clear it", func(s api.GitStatus) bool { return s.Repo && len(s.Files) == 0 })

	gitIn(t, dir, "mv", "same.txt", "moved.txt")
	tr.Touch()
	wait("the rename", func(s api.GitStatus) bool { return s.Files["moved.txt"] == Renamed })
	if o, _ := tr.Original(context.Background(), "moved.txt"); string(o.Content) != "same\n" {
		t.Fatalf("a renamed file's original is its old one: %q", o.Content)
	}
}

// A folder that becomes a repository while it's open (git init in a terminal) gets its
// status without being opened again.
func TestTrackerGitInit(t *testing.T) {
	needGit(t)
	dir, _ := filepath.EvalSymlinks(t.TempDir())
	write(t, filepath.Join(dir, "a.c"), "int a;\n")
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	tr := NewTracker(func() string { return dir }, func() bool { return true }, func() (<-chan api.FSEvent, func()) { return nil, func() {} }, log)
	if st := tr.Refresh(); st.Repo {
		t.Fatalf("a plain folder: %+v", st)
	}
	gitIn(t, dir, "init", "-q")
	if st := tr.Refresh(); !st.Repo || st.Files["a.c"] != Untracked {
		t.Fatalf("after git init: %+v", st)
	}
}
