package testcases

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"milli/internal/api"
)

func tc(id, in, exp string) api.TestCase { return api.TestCase{ID: id, Input: in, Expected: exp} }

// casesStore is Store or Folder.
type casesStore interface {
	Get(abs string) (api.TestCases, error)
	Put(abs string, cases []api.TestCase, base string) (string, error)
}

// get returns a file's cases (failing the test on an error).
func get(t *testing.T, s casesStore, abs string) []api.TestCase {
	t.Helper()
	got, err := s.Get(abs)
	if err != nil {
		t.Fatalf("get %s: %v", abs, err)
	}
	return got.Cases
}

// put replaces a file's cases, from the version saved now.
func put(s casesStore, abs string, cases []api.TestCase) error {
	now, err := s.Get(abs)
	if err != nil {
		return err
	}
	_, err = s.Put(abs, cases, now.Version)
	return err
}

func TestPutGet(t *testing.T) {
	s := NewStore(filepath.Join(t.TempDir(), "cases"))
	if got := get(t, s, "/p/a.cpp"); len(got) != 0 || got == nil {
		t.Fatalf("empty store: %v", got)
	}
	want := []api.TestCase{tc("1", "5\n", "10\n"), tc("2", "1", "")}
	if err := put(s, "/p/a.cpp", want); err != nil {
		t.Fatal(err)
	}
	if got := get(t, s, "/p/a.cpp"); !slices.Equal(got, want) {
		t.Fatalf("got %v", got)
	}
	// A fresh store (milli restarted) reads the same cases.
	if got := get(t, NewStore(s.dir), "/p/a.cpp"); !slices.Equal(got, want) {
		t.Fatalf("after restart got %v", got)
	}
	// No cases: entry removed.
	if err := put(s, "/p/a.cpp", nil); err != nil {
		t.Fatal(err)
	}
	if entries, _ := os.ReadDir(s.dir); len(entries) != 0 {
		t.Fatalf("left %v", entries)
	}
}

func TestLimits(t *testing.T) {
	s := NewStore(t.TempDir())
	big := strings.Repeat("x", api.MaxTestBytes)
	if err := put(s, "/a", []api.TestCase{tc("1", big, big)}); err != nil {
		t.Fatalf("exactly at the limit: %v", err)
	}
	if err := put(s, "/a", []api.TestCase{tc("1", big, big+"x")}); err != ErrTooLarge {
		t.Fatalf("expected output over the limit: %v", err)
	}
	if err := put(s, "/a", []api.TestCase{tc("1", big+"x", "")}); err != ErrTooLarge {
		t.Fatalf("input over the limit: %v", err)
	}
	if err := put(s, "/a", make([]api.TestCase, api.MaxTestCases+1)); err != ErrTooMany {
		t.Fatalf("too many: %v", err)
	}
	if err := put(s, "/a", []api.TestCase{tc("1", "", ""), tc("1", "", "")}); err != ErrBadID {
		t.Fatalf("duplicate ids: %v", err)
	}
}

func TestMoveAndDelete(t *testing.T) {
	s := NewStore(t.TempDir())
	sep := string(filepath.Separator)
	dir := sep + filepath.Join("p", "dsa")
	files := []string{filepath.Join(dir, "a.cpp"), filepath.Join(dir, "g", "b.cpp"), dir + "x" + sep + "c.cpp", sep + filepath.Join("p", "d.cpp")}
	for i, f := range files {
		if err := put(s, f, []api.TestCase{tc("1", string(rune('a'+i)), "")}); err != nil {
			t.Fatal(err)
		}
	}
	// Renaming a folder moves the cases of every file under it, not of "dsax".
	s.Move(dir, sep+filepath.Join("p", "algo"))
	for f, want := range map[string]string{
		filepath.Join(sep, "p", "algo", "a.cpp"):      "a",
		filepath.Join(sep, "p", "algo", "g", "b.cpp"): "b",
		files[0]: "",
		files[2]: "c",
	} {
		got := get(t, s, f)
		if (want == "") != (len(got) == 0) || (want != "" && got[0].Input != want) {
			t.Fatalf("%s: %v, want %q", f, got, want)
		}
	}
	// Renaming a file.
	s.Move(files[3], sep+filepath.Join("p", "e.cpp"))
	if len(get(t, s, files[3])) != 0 || get(t, s, sep+filepath.Join("p", "e.cpp"))[0].Input != "d" {
		t.Fatal("file rename didn't move its cases")
	}
	// Deleting a folder deletes its files' cases only.
	s.Delete(sep + filepath.Join("p", "algo"))
	if len(get(t, s, filepath.Join(sep, "p", "algo", "g", "b.cpp"))) != 0 || len(get(t, s, files[2])) != 1 {
		t.Fatal("delete removed the wrong cases")
	}
}

func TestCorruptEntryIsEmpty(t *testing.T) {
	s := NewStore(t.TempDir())
	if err := put(s, "/a", []api.TestCase{tc("1", "x", "")}); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(s.name("/a"), []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := get(t, s, "/a"); len(got) != 0 {
		t.Fatalf("got %v", got)
	}
}

func TestDefaultDirFollowsXDG(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)

	t.Setenv("XDG_DATA_HOME", "")
	if got, _ := DefaultDir(); got != filepath.Join(home, ".local", "share", "milli", "cases") {
		t.Errorf("unset XDG_DATA_HOME: %s", got)
	}
	t.Setenv("XDG_DATA_HOME", "relative/ignored")
	if got, _ := DefaultDir(); got != filepath.Join(home, ".local", "share", "milli", "cases") {
		t.Errorf("relative XDG_DATA_HOME: %s", got)
	}
	t.Setenv("XDG_DATA_HOME", "/data")
	if got, _ := DefaultDir(); got != "/data/milli/cases" {
		t.Errorf("XDG_DATA_HOME=/data: %s", got)
	}
}

func TestMoveOld(t *testing.T) {
	root := t.TempDir()
	cacheMilli := filepath.Join(root, "cache", "milli")
	old := filepath.Join(cacheMilli, "cases")
	dir := filepath.Join(root, "data", "milli", "cases")

	// Cases saved by an older milli, read back through the new store after the move.
	oldStore := NewStore(old)
	if err := put(oldStore, "/p/a.cpp", []api.TestCase{tc("1", "in-a", "out-a")}); err != nil {
		t.Fatal(err)
	}
	if err := put(oldStore, "/p/b.py", []api.TestCase{tc("1", "old-b", "")}); err != nil {
		t.Fatal(err)
	}
	// b.py already has cases in the new place: those win.
	newStore := NewStore(dir)
	if err := put(newStore, "/p/b.py", []api.TestCase{tc("1", "new-b", "")}); err != nil {
		t.Fatal(err)
	}

	n, err := MoveOld(old, dir)
	if err != nil || n != 1 {
		t.Fatalf("MoveOld = %d, %v; want 1, nil", n, err)
	}
	if got := get(t, newStore, "/p/a.cpp"); len(got) != 1 || got[0].Input != "in-a" {
		t.Errorf("a.cpp after the move: %v", got)
	}
	if got := get(t, newStore, "/p/b.py"); len(got) != 1 || got[0].Input != "new-b" {
		t.Errorf("b.py should keep the new copy: %v", got)
	}
	if _, err := os.Stat(cacheMilli); !os.IsNotExist(err) {
		t.Errorf("the empty old milli cache folder should be gone: %v", err)
	}

	// Nothing left to move: a no-op.
	if n, err := MoveOld(old, dir); n != 0 || err != nil {
		t.Errorf("second MoveOld = %d, %v; want 0, nil", n, err)
	}
}

func TestMoveOldKeepsOtherCacheFiles(t *testing.T) {
	root := t.TempDir()
	cacheMilli := filepath.Join(root, "cache", "milli")
	old := filepath.Join(cacheMilli, "cases")
	if err := put(NewStore(old), "/p/a.cpp", []api.TestCase{tc("1", "x", "")}); err != nil {
		t.Fatal(err)
	}
	other := filepath.Join(cacheMilli, "something-else")
	if err := os.WriteFile(other, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := MoveOld(old, filepath.Join(root, "data")); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(other); err != nil {
		t.Errorf("an unrelated file in the old milli folder was removed: %v", err)
	}
}

// Moving a folder re-keys the cases saved under it, including ones written before this
// store was opened (an earlier session).
func TestMoveFindsEarlierEntries(t *testing.T) {
	dir := t.TempDir()
	earlier := NewStore(dir)
	if err := put(earlier, "/w/sub/a.c", []api.TestCase{{ID: "1", Input: "x"}}); err != nil {
		t.Fatal(err)
	}
	s := NewStore(dir)
	s.Move("/w/sub", "/w/moved")
	if got := get(t, s, "/w/moved/a.c"); len(got) != 1 || got[0].Input != "x" {
		t.Fatalf("moved cases = %+v", got)
	}
	if got := get(t, s, "/w/sub/a.c"); len(got) != 0 {
		t.Fatalf("old cases still there: %+v", got)
	}
	s.Delete("/w/moved")
	if got := get(t, s, "/w/moved/a.c"); len(got) != 0 {
		t.Fatalf("deleted cases still there: %+v", got)
	}
}

// A save is refused when what's saved changed since the page read it, unless the page's
// cases are what's saved now (its own save, repeated).
func TestPutChecksTheVersion(t *testing.T) {
	s := NewStore(t.TempDir())
	first := []api.TestCase{tc("1", "a", "")}
	v1, err := s.Put("/a", first, "")
	if err != nil || v1 == "" || v1 != Version(first) {
		t.Fatalf("first save: %q %v", v1, err)
	}
	if _, err := s.Put("/a", []api.TestCase{tc("1", "b", "")}, ""); err != ErrChanged {
		t.Fatalf("from an old version: %v", err)
	}
	if v, err := s.Put("/a", first, ""); err != nil || v != v1 {
		t.Fatalf("the same cases again: %q %v", v, err)
	}
	// Ids and empty cases don't count: only what the cases say.
	if Version([]api.TestCase{tc("x", "a", "")}) != v1 || Version([]api.TestCase{tc("1", "", "")}) != "" {
		t.Error("the version depends on ids, or blank cases have one")
	}
	// A note is part of what's saved: changing only it is a change, and a case with only a
	// note is kept.
	noted := []api.TestCase{{ID: "1", Input: "a", Note: "why"}}
	if Version(noted) == v1 || blank([]api.TestCase{{ID: "1", Note: "why"}}) {
		t.Error("the note isn't part of the version, or a note-only case is blank")
	}
}

// A file renamed onto a path that has cases (left by a file deleted earlier) keeps both.
func TestMoveKeepsCasesAlreadyThere(t *testing.T) {
	s := NewStore(t.TempDir())
	_ = put(s, "/p/a.c", []api.TestCase{tc("1", "a", ""), tc("2", "same", "")})
	_ = put(s, "/p/b.c", []api.TestCase{tc("1", "b", ""), tc("2", "same", "")})
	s.Move("/p/a.c", "/p/b.c")
	got := get(t, s, "/p/b.c")
	if len(got) != 3 || got[0].Input != "b" || got[2].Input != "a" || len(get(t, s, "/p/a.c")) != 0 {
		t.Fatalf("got %+v", got)
	}
	if Validate(got) != nil {
		t.Fatalf("ids not unique: %+v", got)
	}
}
