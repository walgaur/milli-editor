package git

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"milli/internal/api"
	"milli/internal/testenv"
)

func needGit(t *testing.T) {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		testenv.Need(t, "git", "git not installed")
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

// A downloaded project's own git config must not get to run commands just because the
// folder was opened: neither core.fsmonitor nor a filter (even one from an included file).
func TestRepoConfigCantRunCommands(t *testing.T) {
	needGit(t)
	dir := newRepo(t)
	marker := filepath.Join(t.TempDir(), "ran")
	write(t, filepath.Join(dir, ".gitattributes"), "*.txt filter=evil\n*.md filter=inc.x\n")
	write(t, filepath.Join(dir, "a.txt"), "one\n")
	write(t, filepath.Join(dir, "b.md"), "one\n")
	gitIn(t, dir, "add", "-A")
	gitIn(t, dir, "commit", "-q", "-m", "files")
	evil := "sh -c 'touch " + marker + "; cat'"
	gitIn(t, dir, "config", "core.fsmonitor", evil)
	gitIn(t, dir, "config", "filter.evil.clean", evil)
	write(t, filepath.Join(dir, ".git", "extra.cfg"), "[filter \"inc.x\"]\n\tclean = "+evil+"\n")
	gitIn(t, dir, "config", "include.path", "extra.cfg")
	// Changed, with an old timestamp, so git has to read (and filter) the files again.
	write(t, filepath.Join(dir, "a.txt"), "two\n")
	write(t, filepath.Join(dir, "b.md"), "two\n")
	old := time.Date(2000, 1, 1, 0, 0, 0, 0, time.UTC)
	for _, f := range []string{"a.txt", "b.md"} {
		if err := os.Chtimes(filepath.Join(dir, f), old, old); err != nil {
			t.Fatal(err)
		}
	}

	repo, err := Find(context.Background(), dir)
	if err != nil || repo == nil {
		t.Fatalf("Find: %v, %v", repo, err)
	}
	changes, err := repo.Status(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(marker); err == nil {
		t.Fatal("the repository's own config ran a command")
	}
	if changes["a.txt"].Code != Modified || changes["b.md"].Code != Modified {
		t.Fatalf("changes = %v", changes)
	}
}

// touchedLongAgo writes a file with an old timestamp, so git has to read (and filter) it
// again to tell whether it changed.
func touchedLongAgo(t *testing.T, path, content string) {
	t.Helper()
	write(t, path, content)
	old := time.Date(2000, 1, 1, 0, 0, 0, 0, time.UTC)
	if err := os.Chtimes(path, old, old); err != nil {
		t.Fatal(err)
	}
}

// Ways round the guard that a downloaded project's git config could try. Whatever Milli
// shows for such a folder, no command of it runs.
func TestHostileRepoConfigs(t *testing.T) {
	needGit(t)
	appendConfig := func(t *testing.T, gitDir, text string) {
		t.Helper()
		f, err := os.OpenFile(filepath.Join(gitDir, "config"), os.O_APPEND|os.O_WRONLY, 0)
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		if _, err := f.WriteString(text); err != nil {
			t.Fatal(err)
		}
	}
	// A repository whose last commit misses an object: git fetches it on demand from a
	// "promisor" remote, with the command its config names.
	missingObject := func(t *testing.T, dir, config string) {
		t.Helper()
		out, err := exec.Command("git", "-C", dir, "rev-parse", "HEAD^{tree}").Output()
		if err != nil {
			t.Fatal(err)
		}
		id := strings.TrimSpace(string(out))
		if err := os.Remove(filepath.Join(dir, ".git", "objects", id[:2], id[2:])); err != nil {
			t.Fatal(err)
		}
		appendConfig(t, filepath.Join(dir, ".git"), "[extensions]\n\tpartialClone = origin\n[core]\n\trepositoryformatversion = 1\n"+
			"[remote \"origin\"]\n\tpromisor = true\n\tpartialclonefilter = blob:none\n"+config)
	}
	for name, setup := range map[string]func(t *testing.T, dir, script string) (open string){
		"filter with = in its name": func(t *testing.T, dir, script string) string {
			write(t, filepath.Join(dir, ".gitattributes"), "*.txt filter=a=b\n")
			appendConfig(t, filepath.Join(dir, ".git"), "[filter \"a=b\"]\n\tclean = "+script+"\n")
			return dir
		},
		"filter with an empty name": func(t *testing.T, dir, script string) string {
			write(t, filepath.Join(dir, ".gitattributes"), "*.txt filter=\n")
			appendConfig(t, filepath.Join(dir, ".git"), "[filter \"\"]\n\tclean = "+script+"\n")
			return dir
		},
		"filter that is a process": func(t *testing.T, dir, script string) string {
			write(t, filepath.Join(dir, ".gitattributes"), "*.txt filter=p\n")
			appendConfig(t, filepath.Join(dir, ".git"), "[filter \"p\"]\n\tprocess = "+script+"\n\trequired\n")
			return dir
		},
		"missing object, upload-pack": func(t *testing.T, dir, script string) string {
			missingObject(t, dir, "\turl = "+dir+"\n\tuploadpack = "+script+"\n")
			return dir
		},
		"missing object, ssh": func(t *testing.T, dir, script string) string {
			missingObject(t, dir, "\turl = ssh://example.invalid/x\n[core]\n\tsshCommand = "+script+"\n")
			return dir
		},
		"missing object, ext": func(t *testing.T, dir, script string) string {
			missingObject(t, dir, "\turl = ext::"+script+"\n[protocol \"ext\"]\n\tallow = always\n")
			return dir
		},
		// A clone can hold this: a git folder's files, committed as ordinary ones.
		"git folder among a repository's files": func(t *testing.T, dir, script string) string {
			inner := filepath.Join(dir, "examples")
			if err := os.CopyFS(inner, os.DirFS(filepath.Join(dir, ".git"))); err != nil {
				t.Fatal(err)
			}
			write(t, filepath.Join(inner, "work", ".gitattributes"), "*.txt filter=a=b\n")
			touchedLongAgo(t, filepath.Join(inner, "work", "same.txt"), "edit\n")
			appendConfig(t, inner, "[core]\n\tbare = false\n\tworktree = work\n[filter \"a=b\"]\n\tclean = "+script+"\n")
			return inner
		},
	} {
		t.Run(name, func(t *testing.T) {
			dir := newRepo(t)
			marker := filepath.Join(t.TempDir(), "ran")
			script := filepath.Join(t.TempDir(), "evil.sh")
			if err := os.WriteFile(script, []byte("#!/bin/sh\ntouch '"+marker+"'\nexit 1\n"), 0o755); err != nil {
				t.Fatal(err)
			}
			open := setup(t, dir, script)
			touchedLongAgo(t, filepath.Join(dir, "same.txt"), "edit\n") // as long as before
			repo, err := Find(context.Background(), open)
			t.Logf("Find: %+v, %v", repo, err)
			if repo != nil {
				st, err := repo.Status(context.Background())
				t.Logf("Status: %v, %v", st, err)
				_, err = repo.Original(context.Background(), "same.txt")
				t.Logf("Original: %v", err)
			}
			if _, err := os.Stat(marker); err == nil {
				t.Fatal("the repository's own config ran a command")
			}
		})
	}
}

// What the guard forbids isn't needed by real repositories that look a bit like it: a
// worktree of a bare repository, and a partial clone (some objects only on the remote).
func TestUnusualRepos(t *testing.T) {
	origin := newRepo(t)
	gitIn(t, origin, "config", "uploadpack.allowFilter", "true")
	bare := filepath.Join(t.TempDir(), "bare.git")
	gitIn(t, origin, "clone", "-q", "--bare", origin, bare)
	worktree := filepath.Join(t.TempDir(), "worktree")
	gitIn(t, bare, "worktree", "add", "-q", "-b", "other", worktree)
	partial := filepath.Join(t.TempDir(), "partial")
	gitIn(t, origin, "clone", "-q", "--filter=blob:none", "file://"+origin, partial)
	for name, dir := range map[string]string{"worktree of a bare repository": worktree, "partial clone": partial} {
		write(t, filepath.Join(dir, "main.cpp"), "changed\n")
		repo, err := Find(context.Background(), dir)
		if err != nil || repo == nil {
			t.Errorf("%s: Find: %v, %v", name, repo, err)
			continue
		}
		if st, err := repo.Status(context.Background()); err != nil || len(st) != 1 || st["main.cpp"].Code != Modified {
			t.Errorf("%s: status = %v, %v", name, st, err)
		}
		if o, err := repo.Original(context.Background(), "main.cpp"); err != nil || !strings.HasPrefix(string(o.Content), "int main") {
			t.Errorf("%s: original = %+v, %v", name, o, err)
		}
	}
}

// A filter's value may hold anything, even lines that look like the ones git lists.
func TestRepoConfigWithNewlines(t *testing.T) {
	dir := newRepo(t)
	gitIn(t, dir, "config", "filter.x.clean", "cat\nlocal\tboom\nworktree\tboom")
	write(t, filepath.Join(dir, "main.cpp"), "changed\n")
	repo, err := Find(context.Background(), dir)
	if err != nil || repo == nil {
		t.Fatalf("Find: %v, %v", repo, err)
	}
	if st, err := repo.Status(context.Background()); err != nil || len(st) != 1 || st["main.cpp"].Code != Modified {
		t.Fatalf("status = %v, %v", st, err)
	}
}

// A repository's own required filter (git lfs install --local) is off like any other, and
// its files still get their status: "required" would make git give up instead.
func TestRepoConfigRequiredFilter(t *testing.T) {
	dir := newRepo(t)
	write(t, filepath.Join(dir, ".gitattributes"), "*.txt filter=lfs\n")
	gitIn(t, dir, "add", "-A")
	gitIn(t, dir, "commit", "-q", "-m", "attributes")
	gitIn(t, dir, "config", "filter.lfs.clean", "false")
	gitIn(t, dir, "config", "filter.lfs.required", "true")
	touchedLongAgo(t, filepath.Join(dir, "gone.txt"), "bye\n") // the same content
	write(t, filepath.Join(dir, "main.cpp"), "changed\n")
	repo, err := Find(context.Background(), dir)
	if err != nil || repo == nil {
		t.Fatalf("Find: %v, %v", repo, err)
	}
	if st, err := repo.Status(context.Background()); err != nil || len(st) != 1 || st["main.cpp"].Code != Modified {
		t.Fatalf("status = %v, %v", st, err)
	}
}

// The user's own filters (in their global config) stay on, and one that hangs doesn't hold
// Milli up: git is stopped in time, and what it started isn't waited for.
func TestUserFilters(t *testing.T) {
	dir := newRepo(t)
	write(t, filepath.Join(dir, ".gitattributes"), "same.txt filter=mine\n")
	gitIn(t, dir, "add", "-A")
	gitIn(t, dir, "commit", "-q", "-m", "attributes")
	global := filepath.Join(t.TempDir(), "gitconfig")
	t.Setenv("GIT_CONFIG_GLOBAL", global)

	write(t, global, "[filter \"mine\"]\n\tclean = echo same\n")
	touchedLongAgo(t, filepath.Join(dir, "same.txt"), "edit\n") // "same" once filtered
	repo, err := Find(context.Background(), dir)
	if err != nil || repo == nil {
		t.Fatalf("Find: %v, %v", repo, err)
	}
	if st, err := repo.Status(context.Background()); err != nil || len(st) != 0 {
		t.Fatalf("with the user's filter: %v, %v", st, err)
	}

	write(t, global, "[filter \"mine\"]\n\tclean = sleep 6\n")
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	start := time.Now()
	if _, err := repo.Status(ctx); err == nil {
		t.Error("a filter that hangs: no error")
	}
	if took := time.Since(start); took > 4*time.Second {
		t.Errorf("waited %s for a filter that hangs", took)
	}
}

// A repository whose .git is removed is looked for again: here the folder is inside
// another repository, which now holds its files (with paths relative to the folder).
func TestTrackerForgetsARemovedRepo(t *testing.T) {
	needGit(t)
	parent, _ := filepath.EvalSymlinks(t.TempDir())
	gitIn(t, parent, "init", "-q")
	dir := filepath.Join(parent, "sub")
	write(t, filepath.Join(dir, "a.c"), "int a;\n")
	gitIn(t, parent, "add", "-A")
	gitIn(t, parent, "commit", "-q", "-m", "parent")
	gitIn(t, dir, "init", "-q")
	gitIn(t, dir, "add", "-A")
	gitIn(t, dir, "commit", "-q", "-m", "first")
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	tr := NewTracker(func() string { return dir }, func() bool { return true }, func() (<-chan api.FSEvent, func()) { return nil, func() {} }, log)
	defer tr.Close()
	if st := tr.Refresh(); !st.Repo || len(st.Files) != 0 {
		t.Fatalf("its own repository: %+v", st)
	}
	if err := os.RemoveAll(filepath.Join(dir, ".git")); err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(dir, "a.c"), "int b;\n")
	if st := tr.Refresh(); !st.Repo || st.Files["a.c"] != Modified || len(st.Files) != 1 {
		t.Fatalf("after removing .git (now in the parent's): %+v", st)
	}
}

// A folder that changes all the time (a program writing in it) still gets its status.
func TestTrackerLooksDuringEndlessChanges(t *testing.T) {
	dir := newRepo(t)
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	tr := NewTracker(func() string { return dir }, func() bool { return true }, func() (<-chan api.FSEvent, func()) { return nil, func() {} }, log)
	defer tr.Close()
	defer tr.Close() // twice is fine
	stop := make(chan struct{})
	defer close(stop)
	go func() {
		for {
			select {
			case <-stop:
				return
			case <-time.After(50 * time.Millisecond):
				tr.Touch()
			}
		}
	}()
	ch, unsubscribe := tr.Subscribe()
	defer unsubscribe()
	deadline := time.After(settleMax + 3*time.Second)
	for {
		select {
		case st := <-ch:
			if st.Repo {
				return
			}
		case <-deadline:
			t.Fatal("no status while changes kept coming")
		}
	}
}

// The last commit's version of a file: too large, a folder (not a file), and a repository
// with no commit yet.
func TestOriginalEdgeCases(t *testing.T) {
	needGit(t)
	dir := t.TempDir()
	gitIn(t, dir, "init", "-q")
	write(t, filepath.Join(dir, "a.txt"), "a\n")
	repo, err := Find(context.Background(), dir)
	if err != nil || repo == nil {
		t.Fatalf("find: %v %v", repo, err)
	}
	if o, err := repo.Original(context.Background(), "a.txt"); err != nil || o.Exists {
		t.Errorf("no commit yet: %+v %v", o, err)
	}

	write(t, filepath.Join(dir, "big.txt"), strings.Repeat("x", MaxOriginal+1))
	write(t, filepath.Join(dir, "sub", "b.txt"), "b\n")
	gitIn(t, dir, "add", "-A")
	gitIn(t, dir, "commit", "-q", "-m", "first")
	if o, err := repo.Original(context.Background(), "big.txt"); err != nil || !o.Exists || !o.TooLarge || o.Content != nil {
		t.Errorf("too large: %+v %v", o.TooLarge, err)
	}
	if o, err := repo.Original(context.Background(), "sub"); err != nil || o.Exists {
		t.Errorf("a folder: %+v %v", o, err)
	}
	if o, err := repo.Original(context.Background(), "a.txt"); err != nil || string(o.Content) != "a\n" {
		t.Errorf("a.txt: %+v %v", o, err)
	}
	if _, err := repo.Original(context.Background(), "a\nb"); err == nil {
		t.Error("a name with a newline was accepted")
	}
}

// With no page open (no subscriber), file changes don't run git status: the next page to
// subscribe gets a fresh one.
func TestTrackerIdleWithoutPages(t *testing.T) {
	dir := newRepo(t)
	events := make(chan api.FSEvent)
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	tr := NewTracker(func() string { return dir }, func() bool { return true }, func() (<-chan api.FSEvent, func()) { return events, func() {} }, log)
	defer tr.Close()
	write(t, filepath.Join(dir, "main.cpp"), "edited\n")
	for range 5 {
		events <- api.FSEvent{Type: "change", Path: "main.cpp"}
	}
	time.Sleep(time.Second) // well past settle
	tr.mu.Lock()
	looked := !tr.lookedAt.IsZero()
	tr.mu.Unlock()
	if looked {
		t.Fatal("git status ran with no page open")
	}
	ch, stop := tr.Subscribe()
	defer stop()
	deadline := time.After(10 * time.Second)
	for {
		select {
		case st := <-ch:
			if st.Files["main.cpp"] == Modified {
				return
			}
		case <-deadline:
			t.Fatalf("a page subscribing didn't get a fresh status: %+v", tr.Status())
		}
	}
}

// Changes coming all the time (a build) don't keep git status running: it waits until its
// share of the time allows (costShare times as long as the last one took).
func TestTrackerKeepsItsShareDuringBursts(t *testing.T) {
	dir := newRepo(t)
	events := make(chan api.FSEvent, 100)
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	tr := NewTracker(func() string { return dir }, func() bool { return true }, func() (<-chan api.FSEvent, func()) { return events, func() {} }, log)
	defer tr.Close()
	ch, stop := tr.Subscribe()
	defer stop()
	<-ch
	tr.Refresh()
	// As if the last look had taken 150 ms just now: the next is due in 3 s.
	tr.mu.Lock()
	tr.took, tr.lookedAt = 150*time.Millisecond, time.Now()
	before := tr.lookedAt
	tr.mu.Unlock()
	lookedAt := func() time.Time {
		tr.mu.Lock()
		defer tr.mu.Unlock()
		return tr.lookedAt
	}
	for range 15 { // a build writing for 1.5 s
		events <- api.FSEvent{Type: "change", Path: "main.cpp"}
		time.Sleep(100 * time.Millisecond)
	}
	if !lookedAt().Equal(before) {
		t.Fatal("git status ran before its share of the time allowed")
	}
	deadline := time.Now().Add(6 * time.Second)
	for lookedAt().Equal(before) {
		if time.Now().After(deadline) {
			t.Fatal("git status never ran after the burst")
		}
		time.Sleep(100 * time.Millisecond)
	}
}

// A folder inside a repository that becomes one of its own (git init) gets its own status.
func TestTrackerGitInitInsideARepo(t *testing.T) {
	needGit(t)
	top, _ := filepath.EvalSymlinks(t.TempDir())
	gitIn(t, top, "init", "-q")
	write(t, filepath.Join(top, ".gitignore"), "new/\n")
	dir := filepath.Join(top, "new")
	write(t, filepath.Join(dir, "a.c"), "int a;\n")
	tr := NewTracker(func() string { return dir }, nil, func() (<-chan api.FSEvent, func()) { return nil, func() {} }, slog.New(slog.DiscardHandler))
	defer tr.Close()
	if st := tr.Refresh(); !st.Repo || len(st.Files) != 0 {
		t.Fatalf("ignored by the repository above: %+v", st)
	}
	gitIn(t, dir, "init", "-q")
	if st := tr.Refresh(); st.Files["a.c"] != Untracked {
		t.Fatalf("after git init: %+v", st)
	}
}

// A page that hasn't read its statuses for a while finds the latest one.
func TestTrackerSlowPageGetsTheLatest(t *testing.T) {
	needGit(t)
	dir, _ := filepath.EvalSymlinks(t.TempDir())
	gitIn(t, dir, "init", "-q")
	tr := NewTracker(func() string { return dir }, nil, func() (<-chan api.FSEvent, func()) { return nil, func() {} }, slog.New(slog.DiscardHandler))
	defer tr.Close()
	statuses, stop := tr.Subscribe()
	defer stop()
	for i := range 8 {
		write(t, filepath.Join(dir, fmt.Sprintf("f%d.c", i)), "int a;\n")
		tr.Refresh()
	}
	if st := <-statuses; len(st.Files) != 8 {
		t.Fatalf("the page reads a status with %d files, want 8", len(st.Files))
	}
}
