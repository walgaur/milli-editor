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

func TestPutGet(t *testing.T) {
	s := NewStore(filepath.Join(t.TempDir(), "cases"))
	if got := s.Get("/p/a.cpp"); len(got) != 0 || got == nil {
		t.Fatalf("empty store: %v", got)
	}
	want := []api.TestCase{tc("1", "5\n", "10\n"), tc("2", "1", "")}
	if err := s.Put("/p/a.cpp", want); err != nil {
		t.Fatal(err)
	}
	if got := s.Get("/p/a.cpp"); !slices.Equal(got, want) {
		t.Fatalf("got %v", got)
	}
	// A fresh store (milli restarted) reads the same cases.
	if got := NewStore(s.dir).Get("/p/a.cpp"); !slices.Equal(got, want) {
		t.Fatalf("after restart got %v", got)
	}
	// No cases: entry removed.
	if err := s.Put("/p/a.cpp", nil); err != nil {
		t.Fatal(err)
	}
	if entries, _ := os.ReadDir(s.dir); len(entries) != 0 {
		t.Fatalf("left %v", entries)
	}
}

func TestLimits(t *testing.T) {
	s := NewStore(t.TempDir())
	big := strings.Repeat("x", api.MaxTestCaseBytes/2)
	if err := s.Put("/a", []api.TestCase{tc("1", big, big)}); err != nil {
		t.Fatalf("exactly at the limit: %v", err)
	}
	if err := s.Put("/a", []api.TestCase{tc("1", big, big+"x")}); err != ErrTooLarge {
		t.Fatalf("over the limit: %v", err)
	}
	if err := s.Put("/a", make([]api.TestCase, api.MaxTestCases+1)); err != ErrTooMany {
		t.Fatalf("too many: %v", err)
	}
	if err := s.Put("/a", []api.TestCase{tc("1", "", ""), tc("1", "", "")}); err != ErrBadID {
		t.Fatalf("duplicate ids: %v", err)
	}
}

func TestMoveAndDelete(t *testing.T) {
	s := NewStore(t.TempDir())
	sep := string(filepath.Separator)
	dir := sep + filepath.Join("p", "dsa")
	files := []string{filepath.Join(dir, "a.cpp"), filepath.Join(dir, "g", "b.cpp"), dir + "x" + sep + "c.cpp", sep + filepath.Join("p", "d.cpp")}
	for i, f := range files {
		if err := s.Put(f, []api.TestCase{tc("1", string(rune('a'+i)), "")}); err != nil {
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
		got := s.Get(f)
		if (want == "") != (len(got) == 0) || (want != "" && got[0].Input != want) {
			t.Fatalf("%s: %v, want %q", f, got, want)
		}
	}
	// Renaming a file.
	s.Move(files[3], sep+filepath.Join("p", "e.cpp"))
	if len(s.Get(files[3])) != 0 || s.Get(sep + filepath.Join("p", "e.cpp"))[0].Input != "d" {
		t.Fatal("file rename didn't move its cases")
	}
	// Deleting a folder deletes its files' cases only.
	s.Delete(sep + filepath.Join("p", "algo"))
	if len(s.Get(filepath.Join(sep, "p", "algo", "g", "b.cpp"))) != 0 || len(s.Get(files[2])) != 1 {
		t.Fatal("delete removed the wrong cases")
	}
}

func TestCorruptEntryIsEmpty(t *testing.T) {
	s := NewStore(t.TempDir())
	if err := s.Put("/a", []api.TestCase{tc("1", "x", "")}); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(s.name("/a"), []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := s.Get("/a"); len(got) != 0 {
		t.Fatalf("got %v", got)
	}
}
