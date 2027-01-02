package testcases

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"syscall"
	"testing"
	"time"

	"milli/internal/api"
	"milli/internal/testenv"
)

// testFolder is an open folder with the given (empty) source files, and its store.
func testFolder(t *testing.T, files ...string) (string, *Folder) {
	t.Helper()
	root := t.TempDir()
	for _, f := range files {
		p := filepath.Join(root, f)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, nil, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return root, NewStore(t.TempDir()).InFolder(root)
}

func readFile(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func exists(path string) bool {
	_, err := os.Lstat(path)
	return err == nil
}

func TestFolderKeepsCasesInTheFolder(t *testing.T) {
	root, f := testFolder(t, "src/a.cpp")
	src := filepath.Join(root, "src", "a.cpp")
	if got, err := f.Get(src); err != nil || len(got.Cases) != 0 || got.Version != "" || got.File != ".milli/tests/src/a.cpp.toml" {
		t.Fatalf("no cases yet: %+v %v", got, err)
	}
	if exists(filepath.Join(root, ".milli")) {
		t.Fatal("reading created .milli")
	}
	want := []api.TestCase{tc("p1", "2\n", "4\n")}
	if err := put(f, src, want); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(root, ".milli", "tests", "src", "a.cpp.toml")
	if got := readFile(t, file); got != "format = 1\n\n[[case]]\ninput = '''\n2\n'''\nexpected = '''\n4\n'''\n" {
		t.Fatalf("file:\n%s", got)
	}
	if got := get(t, f, src); len(got) != 1 || got[0].Input != "2\n" || got[0].Expected != "4\n" {
		t.Fatalf("read back: %+v", got)
	}
	// Blank cases (the page's one empty case) remove the file, and .milli with it.
	if err := put(f, src, []api.TestCase{tc("p1", "", "")}); err != nil {
		t.Fatal(err)
	}
	if exists(filepath.Join(root, ".milli")) {
		t.Fatal(".milli left behind")
	}
}

// .milli is pruned only when empty: anything else in it stays.
func TestFolderLeavesOtherFilesInMilli(t *testing.T) {
	root, f := testFolder(t, "a.py")
	_ = os.MkdirAll(filepath.Join(root, ".milli"), 0o755)
	_ = os.WriteFile(filepath.Join(root, ".milli", "settings.toml"), nil, 0o644)
	src := filepath.Join(root, "a.py")
	_ = put(f, src, []api.TestCase{tc("1", "x", "")})
	_ = put(f, src, nil)
	if !exists(filepath.Join(root, ".milli", "settings.toml")) || exists(filepath.Join(root, ".milli", "tests")) {
		t.Fatal("wrong things removed")
	}
}

// Cases an earlier version kept in the data folder move into the folder when read; when
// both places have cases, the folder's win.
func TestFolderTakesOverOldCases(t *testing.T) {
	root, f := testFolder(t, "a.c", "b.c")
	a, b := filepath.Join(root, "a.c"), filepath.Join(root, "b.c")
	_ = put(f.data, a, []api.TestCase{tc("1", "old a", "")})
	_ = put(f.data, b, []api.TestCase{tc("1", "old b", "")})
	_ = os.MkdirAll(filepath.Join(root, ".milli", "tests"), 0o755)
	_ = os.WriteFile(filepath.Join(root, ".milli", "tests", "b.c.toml"), []byte("[[case]]\ninput = 'repo b'\n"), 0o644)

	if got := get(t, f, a); len(got) != 1 || got[0].Input != "old a" {
		t.Fatalf("a: %+v", got)
	}
	if !exists(filepath.Join(root, ".milli", "tests", "a.c.toml")) || len(get(t, f.data, a)) != 0 {
		t.Fatal("a's cases didn't move into the folder")
	}
	if got := get(t, f, b); len(got) != 1 || got[0].Input != "repo b" {
		t.Fatalf("b: %+v", got)
	}
	if len(get(t, f.data, b)) != 0 {
		t.Fatal("b's old copy is still in the data folder")
	}
}

// A file that can't be read is reported, and never written over.
func TestFolderUnreadableFile(t *testing.T) {
	root, f := testFolder(t, "a.c")
	src := filepath.Join(root, "a.c")
	file := filepath.Join(root, ".milli", "tests", "a.c.toml")
	_ = os.MkdirAll(filepath.Dir(file), 0o755)
	conflicted := "[[case]]\n<<<<<<< HEAD\ninput = 'a'\n=======\ninput = 'b'\n>>>>>>> main\n"
	_ = os.WriteFile(file, []byte(conflicted), 0o644)

	_, err := f.Get(src)
	var bad *UnreadableError
	if !errors.As(err, &bad) || !errors.Is(err, ErrUnreadable) || bad.File != ".milli/tests/a.c.toml" {
		t.Fatalf("get: %v", err)
	}
	if _, err := f.Put(src, []api.TestCase{tc("1", "x", "")}, ""); !errors.Is(err, ErrUnreadable) {
		t.Fatalf("put: %v", err)
	}
	f.Move(src, filepath.Join(root, "b.c"))
	if readFile(t, file) != conflicted {
		t.Fatal("the file was changed")
	}
}

// Edited outside Milli (a git pull): a save from before is refused.
func TestFolderChangedOnDisk(t *testing.T) {
	root, f := testFolder(t, "a.c")
	src := filepath.Join(root, "a.c")
	v, err := f.Put(src, []api.TestCase{tc("1", "mine", "")}, "")
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(root, ".milli", "tests", "a.c.toml")
	// Laid out differently but saying the same: not a change.
	_ = os.WriteFile(file, []byte("[[case]]\n  input = \"mine\"\n"), 0o644)
	if got, _ := f.Get(src); got.Version != v {
		t.Fatal("the layout changed the version")
	}
	_ = os.WriteFile(file, []byte("[[case]]\ninput = 'theirs'\n"), 0o644)
	if _, err := f.Put(src, []api.TestCase{tc("1", "mine, edited", "")}, v); err != ErrChanged {
		t.Fatalf("save over a change: %v", err)
	}
	if got := get(t, f, src); got[0].Input != "theirs" {
		t.Fatalf("overwritten: %+v", got)
	}
}

func TestFolderRenameCopyDelete(t *testing.T) {
	root, f := testFolder(t, "dsa/a.c", "dsa/g/b.c", "dsax/c.c", "d.c")
	p := func(rel string) string { return filepath.Join(root, filepath.FromSlash(rel)) }
	for i, rel := range []string{"dsa/a.c", "dsa/g/b.c", "dsax/c.c", "d.c"} {
		if err := put(f, p(rel), []api.TestCase{tc("1", string(rune('a'+i)), "")}); err != nil {
			t.Fatal(err)
		}
	}
	input := func(rel string) string {
		if got := get(t, f, p(rel)); len(got) > 0 {
			return got[0].Input
		}
		return ""
	}

	// A folder renamed in Milli (renamed on disk first): every file's cases move, not dsax's.
	_ = os.Rename(p("dsa"), p("algo"))
	f.Move(p("dsa"), p("algo"))
	if input("algo/a.c") != "a" || input("algo/g/b.c") != "b" || input("dsax/c.c") != "c" || exists(p(".milli/tests/dsa")) {
		t.Fatal("folder rename")
	}
	// A file.
	_ = os.Rename(p("d.c"), p("e.c"))
	f.Move(p("d.c"), p("e.c"))
	if input("e.c") != "d" || exists(p(".milli/tests/d.c.toml")) {
		t.Fatal("file rename")
	}
	// Duplicated.
	_ = os.WriteFile(p("e_copy.c"), nil, 0o644)
	f.Copy(p("e.c"), p("e_copy.c"))
	if input("e_copy.c") != "d" || input("e.c") != "d" {
		t.Fatal("duplicate")
	}
	// Deleted: a folder's cases go, its neighbour's stay.
	_ = os.RemoveAll(p("algo"))
	f.Delete(p("algo"))
	if exists(p(".milli/tests/algo")) || input("dsax/c.c") != "c" {
		t.Fatal("delete")
	}
}

// Renamed or deleted outside Milli: listed, then attached to another file or deleted.
func TestFolderOrphans(t *testing.T) {
	root, f := testFolder(t, "new.c", "kept.c")
	p := func(rel string) string { return filepath.Join(root, rel) }
	for _, rel := range []string{"old.c", "gone.c", "kept.c"} {
		_ = os.WriteFile(p(rel), nil, 0o644)
		_ = put(f, p(rel), []api.TestCase{tc("1", rel, "")})
	}
	_ = put(f.data, p("older.c"), []api.TestCase{tc("1", "older", ""), tc("2", "x", "")}) // an earlier version's
	_ = os.WriteFile(p(".milli/tests/broken.c.toml"), []byte("[[case"), 0o644)
	_ = os.Remove(p("old.c"))
	_ = os.Remove(p("gone.c"))

	var got []string
	for _, o := range f.Orphans() {
		rel, _ := filepath.Rel(root, o.Path)
		if o.Unreadable != "" {
			rel += " (unreadable)"
		}
		got = append(got, rel)
		if rel == "older.c" && o.Cases != 2 {
			t.Errorf("older.c: %d cases", o.Cases)
		}
	}
	slices.Sort(got)
	if !slices.Equal(got, []string{"broken.c (unreadable)", "gone.c", "old.c", "older.c"}) {
		t.Fatalf("orphans: %v", got)
	}

	_ = put(f, p("new.c"), []api.TestCase{tc("1", "new", "")})
	if err := f.Attach(p("old.c"), p("new.c")); err != nil {
		t.Fatal(err)
	}
	if err := f.Attach(p("older.c"), p("new.c")); err != nil {
		t.Fatal(err)
	}
	var inputs []string
	for _, c := range get(t, f, p("new.c")) {
		inputs = append(inputs, c.Input)
	}
	if !slices.Equal(inputs, []string{"new", "old.c", "older", "x"}) {
		t.Fatalf("new.c: %v", inputs)
	}
	f.Delete(p("gone.c"))
	f.Delete(p("broken.c"))
	if n := len(f.Orphans()); n != 0 {
		t.Fatalf("%d orphans left", n)
	}
}

// Milli's own folder has no cases of its own.
func TestFolderIgnoresMilliFolder(t *testing.T) {
	root, f := testFolder(t)
	if f.file(filepath.Join(root, ".milli", "tests", "a.c.toml")) != "" || f.file(root) != "" || f.file(filepath.Dir(root)) != "" {
		t.Fatal("a path outside the folder's files has a case file")
	}
}

// Giving a file's cases to itself changes nothing; a huge file isn't read.
func TestFolderAttachToItselfAndHugeFiles(t *testing.T) {
	root, f := testFolder(t, "a.c", "b.c")
	a := filepath.Join(root, "a.c")
	_ = put(f, a, []api.TestCase{tc("1", "x", "")})
	if err := f.Attach(a, a); err != nil || len(get(t, f, a)) != 1 {
		t.Fatalf("attach to itself: %v", err)
	}
	huge := filepath.Join(root, ".milli", "tests", "b.c.toml")
	if err := os.WriteFile(huge, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(huge, maxFileBytes+1); err != nil {
		t.Fatal(err)
	}
	if _, err := f.Get(filepath.Join(root, "b.c")); !errors.Is(err, ErrUnreadable) {
		t.Fatalf("huge file: %v", err)
	}
}

// A cloned repo can hold links in .milli meant to make Milli write or delete elsewhere:
// nothing outside .milli is ever written or deleted through them.
func TestFolderLinksDontLeadOut(t *testing.T) {
	outside := t.TempDir()
	mustWrite := func(p, text string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	mustWrite(filepath.Join(outside, "b", "keep.txt"), "mine")
	mustWrite(filepath.Join(outside, "b", "x.cpp.toml"), "[[case]]\ninput = 'theirs'\n")

	t.Run("a link inside .milli/tests", func(t *testing.T) {
		root, f := testFolder(t, "a/b/x.cpp", "a/b/y.cpp")
		if err := os.MkdirAll(filepath.Join(root, ".milli", "tests"), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(outside, filepath.Join(root, ".milli", "tests", "a")); err != nil {
			t.Fatal(err)
		}
		// Reading through it: refused, not the outside file's cases.
		got, err := f.Get(filepath.Join(root, "a", "b", "x.cpp"))
		if err == nil || len(got.Cases) > 0 {
			t.Errorf("read through the link: %+v %v", got, err)
		}
		// Writing through it: refused.
		if _, err := f.Put(filepath.Join(root, "a", "b", "y.cpp"), []api.TestCase{tc("1", "in", "out")}, Version(nil)); err == nil {
			t.Error("saved through the link")
		}
		if exists(filepath.Join(outside, "b", "y.cpp.toml")) {
			t.Fatal("a case file was written outside the folder")
		}
		// Deleting a folder whose cases would be under the link: nothing outside goes.
		f.Delete(filepath.Join(root, "a", "b"))
		f.Delete(filepath.Join(root, "a", "b", "x.cpp"))
		if readFile(t, filepath.Join(outside, "b", "keep.txt")) != "mine" || !exists(filepath.Join(outside, "b", "x.cpp.toml")) {
			t.Fatal("something outside the folder was deleted")
		}
	})

	t.Run(".milli is a link", func(t *testing.T) {
		root, f := testFolder(t, "b/x.cpp", "b/y.cpp")
		if err := os.Symlink(outside, filepath.Join(root, ".milli")); err != nil {
			t.Fatal(err)
		}
		mustWrite(filepath.Join(outside, "tests", "b", "x.cpp.toml"), "[[case]]\ninput = 'theirs'\n")
		var bad *UnreadableError
		if _, err := f.Get(filepath.Join(root, "b", "x.cpp")); !errors.As(err, &bad) || bad.File != ".milli" {
			t.Errorf("read: %v", err)
		}
		if _, err := f.Put(filepath.Join(root, "b", "y.cpp"), []api.TestCase{tc("1", "in", "out")}, Version(nil)); err == nil {
			t.Error("saved through a linked .milli")
		}
		f.Delete(filepath.Join(root, "b"))
		if !exists(filepath.Join(outside, "tests", "b", "x.cpp.toml")) || exists(filepath.Join(outside, "tests", "b", "y.cpp.toml")) {
			t.Fatal("something outside the folder was written or deleted")
		}
		if len(f.Orphans()) != 0 {
			t.Error("orphans listed from a linked .milli")
		}
	})

	t.Run("a link that stays inside .milli", func(t *testing.T) {
		root, f := testFolder(t, "a/x.cpp", "real/x.cpp")
		src := filepath.Join(root, "real", "x.cpp")
		if _, err := f.Put(src, []api.TestCase{tc("1", "in", "out")}, Version(nil)); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink("real", filepath.Join(root, ".milli", "tests", "a")); err != nil {
			t.Fatal(err)
		}
		if got, err := f.Get(filepath.Join(root, "a", "x.cpp")); err != nil || len(got.Cases) != 1 {
			t.Errorf("read through a link inside .milli: %+v %v", got, err)
		}
	})
}

// A named pipe as a case file would block the reader (and, holding the lock, every case
// request after it): it's reported as unreadable instead.
func TestFolderNamedPipe(t *testing.T) {
	root, f := testFolder(t, "x.cpp")
	if err := os.MkdirAll(filepath.Join(root, ".milli", "tests"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Mkfifo(filepath.Join(root, ".milli", "tests", "x.cpp.toml"), 0o644); err != nil {
		testenv.Need(t, "fifo", "no named pipes here: "+err.Error())
	}
	done := make(chan error, 1)
	go func() {
		_, err := f.Get(filepath.Join(root, "x.cpp"))
		done <- err
	}()
	select {
	case err := <-done:
		var bad *UnreadableError
		if !errors.As(err, &bad) {
			t.Errorf("got %v, want unreadable", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("reading a named pipe blocked")
	}
}

// On a disk that ignores case, a.c and A.c are one file, and so are their cases' files: a
// rename that changes only the case keeps them. (Here one is a link to the other's folder.)
func TestFolderRenameToTheSameFile(t *testing.T) {
	root, f := testFolder(t, "src/a.c")
	p := func(rel string) string { return filepath.Join(root, filepath.FromSlash(rel)) }
	if err := put(f, p("src/a.c"), []api.TestCase{tc("1", "in", "")}); err != nil {
		t.Fatal(err)
	}
	f.Move(p("src/a.c"), p("src/a.c"))
	if got := get(t, f, p("src/a.c")); len(got) != 1 {
		t.Fatalf("the same name: %d cases left", len(got))
	}
	if err := os.Symlink("src", p(".milli/tests/SRC")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("src", p("SRC")); err != nil {
		t.Fatal(err)
	}
	f.Move(p("src"), p("SRC"))
	if got := get(t, f, p("SRC/a.c")); len(got) != 1 || got[0].Input != "in" {
		t.Fatalf("another case: %+v", got)
	}
}
