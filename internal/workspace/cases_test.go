package workspace

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"milli/internal/api"
	"milli/internal/testcases"
)

// stores wires a test case store the way Milli does: a folder keeps its cases in itself,
// the temporary files in the data folder.
func stores(s *testcases.Store) CaseStores {
	return func(root string, temporary bool) CaseStore {
		if temporary {
			return s
		}
		return s.InFolder(root)
	}
}

// saveCases saves one case with the given input for a file, from the version saved now.
func saveCases(t *testing.T, svc *Service, rel, input string) {
	t.Helper()
	now, err := svc.TestCases(rel)
	must(t, err)
	_, err = svc.SaveTestCases(api.TestCases{Path: rel, Cases: []api.TestCase{{ID: "1", Input: input}}, Version: now.Version})
	must(t, err)
}

func folderWithCases(t *testing.T, files ...string) (string, *Service) {
	t.Helper()
	root := newRoot(t)
	svc := NewService(&memStore{}, nil)
	svc.SetTestCases(stores(testcases.NewStore(filepath.Join(t.TempDir(), "cases"))))
	must(t, svc.Open(root))
	for _, f := range files {
		p := filepath.Join(root, filepath.FromSlash(f))
		must(t, os.MkdirAll(filepath.Dir(p), 0o755))
		must(t, os.WriteFile(p, nil, 0o644))
	}
	return root, svc
}

// The folder's .milli isn't shown, listed or given test cases of its own.
func TestCasesFolderIsHidden(t *testing.T) {
	_, svc := folderWithCases(t, "src/a.c")
	saveCases(t, svc, "src/a.c", "x")
	tree, err := svc.Tree("")
	must(t, err)
	for _, e := range tree.Entries {
		if e.Name == ".milli" {
			t.Fatal(".milli is in the file tree")
		}
	}
	list, err := svc.ListFiles()
	must(t, err)
	if !slices.Equal(list.Files, []string{"src/a.c"}) {
		t.Fatalf("quick open lists %v", list.Files)
	}
	if _, err := svc.TestCases(".milli/tests/src/a.c.toml"); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("cases of a file in .milli: %v", err)
	}
	got, err := svc.TestCases("src/a.c")
	must(t, err)
	if got.Path != "src/a.c" || got.File != ".milli/tests/src/a.c.toml" || got.Version == "" {
		t.Fatalf("got %+v", got)
	}
}

// A save from an old version is refused (409 for the page).
func TestSaveTestCasesChecksTheVersion(t *testing.T) {
	_, svc := folderWithCases(t, "a.c")
	saveCases(t, svc, "a.c", "one")
	_, err := svc.SaveTestCases(api.TestCases{Path: "a.c", Cases: []api.TestCase{{ID: "1", Input: "two"}}, Version: ""})
	if !errors.Is(err, testcases.ErrChanged) {
		t.Fatalf("got %v", err)
	}
}

// A file renamed outside Milli leaves its cases behind; they're listed, and given to
// another file or deleted.
func TestOrphanTestCases(t *testing.T) {
	isolateTemp(t)
	root, svc := folderWithCases(t, "old.c", "gone.c", "new.c")
	saveCases(t, svc, "old.c", "old")
	saveCases(t, svc, "gone.c", "gone")
	must(t, os.Rename(filepath.Join(root, "old.c"), filepath.Join(root, "renamed.c")))
	must(t, os.Remove(filepath.Join(root, "gone.c")))

	got := svc.OrphanTestCases().Files
	if len(got) != 2 || got[0] != (api.OrphanFile{Path: "gone.c", Cases: 1}) || got[1].Path != "old.c" {
		t.Fatalf("orphans: %+v", got)
	}
	if err := svc.AttachTestCases(api.AttachTestCases{From: "old.c", To: "missing.c"}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("to a file that isn't there: %v", err)
	}
	must(t, svc.AttachTestCases(api.AttachTestCases{From: "old.c", To: "renamed.c"}))
	if tc, _ := svc.TestCases("renamed.c"); len(tc.Cases) != 1 || tc.Cases[0].Input != "old" {
		t.Fatalf("renamed.c: %+v", tc)
	}
	must(t, svc.DeleteTestCases("gone.c"))
	if got := svc.OrphanTestCases().Files; len(got) != 0 {
		t.Fatalf("left: %+v", got)
	}

	// The temporary files have none (nothing renames them outside Milli).
	must(t, svc.UseTemporary())
	if got := svc.OrphanTestCases().Files; len(got) != 0 {
		t.Fatalf("temporary files: %+v", got)
	}
}
