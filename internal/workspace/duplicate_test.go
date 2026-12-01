package workspace

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"milli/internal/api"
	"milli/internal/testcases"
)

func TestCopyName(t *testing.T) {
	for _, tt := range []struct {
		name string
		dir  bool
		n    int
		want string
	}{
		{"bfs.cpp", false, 1, "bfs_copy.cpp"},
		{"bfs.cpp", false, 2, "bfs_copy2.cpp"},
		{"Makefile", false, 1, "Makefile_copy"},
		{".env", false, 1, ".env_copy"},
		{"graphs", true, 1, "graphs_copy"},
		{"v1.2", true, 3, "v1.2_copy3"},
	} {
		if got := copyName(tt.name, tt.dir, tt.n); got != tt.want {
			t.Errorf("copyName(%q, %v, %d) = %q, want %q", tt.name, tt.dir, tt.n, got, tt.want)
		}
	}
}

func TestDuplicate(t *testing.T) {
	isolateTemp(t)
	root := newRoot(t)
	cases := testcases.NewStore(filepath.Join(t.TempDir(), "cases"))
	svc := NewService(&memStore{}, nil)
	svc.SetTestCases(cases)
	must(t, svc.Open(root))
	write := func(rel, content string, perm os.FileMode) {
		t.Helper()
		p := filepath.Join(root, filepath.FromSlash(rel))
		must(t, os.MkdirAll(filepath.Dir(p), 0o755))
		must(t, os.WriteFile(p, []byte(content), perm))
	}
	write("bfs.cpp", "int main(){}", 0o644)
	write("graphs/dfs.cpp", "dfs", 0o644)
	write("graphs/deep/run.sh", "#!/bin/sh", 0o755)
	if runtime.GOOS != "windows" {
		must(t, os.Symlink("dfs.cpp", filepath.Join(root, "graphs", "link.cpp")))
	}
	must(t, svc.SaveTestCases(api.TestCases{Path: "bfs.cpp", Cases: []api.TestCase{{ID: "1", Input: "5"}}}))
	must(t, svc.SaveTestCases(api.TestCases{Path: "graphs/dfs.cpp", Cases: []api.TestCase{{ID: "1", Input: "7"}}}))

	// A file: "_copy", then "_copy2"; content and cases copied.
	got, err := svc.Duplicate("bfs.cpp")
	must(t, err)
	got2, err := svc.Duplicate("bfs.cpp")
	must(t, err)
	if got != "bfs_copy.cpp" || got2 != "bfs_copy2.cpp" {
		t.Fatalf("copies = %q, %q", got, got2)
	}
	if b, _ := os.ReadFile(filepath.Join(root, "bfs_copy.cpp")); string(b) != "int main(){}" {
		t.Fatalf("content = %q", b)
	}
	if tc, _ := svc.TestCases("bfs_copy.cpp"); len(tc.Cases) != 1 || tc.Cases[0].Input != "5" {
		t.Fatalf("cases not copied: %+v", tc)
	}

	// A folder: same names inside, permissions kept, symlinks as links, cases copied.
	got, err = svc.Duplicate("graphs")
	must(t, err)
	if got != "graphs_copy" {
		t.Fatalf("folder copy = %q", got)
	}
	if b, _ := os.ReadFile(filepath.Join(root, "graphs_copy", "dfs.cpp")); string(b) != "dfs" {
		t.Fatalf("nested content = %q", b)
	}
	if runtime.GOOS != "windows" {
		st, err := os.Stat(filepath.Join(root, "graphs_copy", "deep", "run.sh"))
		if err != nil || st.Mode().Perm()&0o100 == 0 {
			t.Fatalf("executable bit lost: %v %v", st, err)
		}
		if target, err := os.Readlink(filepath.Join(root, "graphs_copy", "link.cpp")); err != nil || target != "dfs.cpp" {
			t.Fatalf("symlink = %q, %v", target, err)
		}
	}
	if tc, _ := svc.TestCases("graphs_copy/dfs.cpp"); len(tc.Cases) != 1 || tc.Cases[0].Input != "7" {
		t.Fatalf("nested cases not copied: %+v", tc)
	}
	// The original is untouched.
	if tc, _ := svc.TestCases("graphs/dfs.cpp"); len(tc.Cases) != 1 {
		t.Fatal("original cases changed")
	}

	if _, err := svc.Duplicate(""); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("root: %v", err)
	}
	if _, err := svc.Duplicate("missing.cpp"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing: %v", err)
	}
	if _, err := svc.Duplicate("../x"); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("escape: %v", err)
	}
}
