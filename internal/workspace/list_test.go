package workspace

import (
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"testing"
)

func TestListFiles(t *testing.T) {
	root := newRoot(t)
	write := func(rel string) {
		t.Helper()
		p := filepath.Join(root, filepath.FromSlash(rel))
		must(t, os.MkdirAll(filepath.Dir(p), 0o755))
		must(t, os.WriteFile(p, nil, 0o644))
	}
	for _, f := range []string{"a.cpp", "hello/test.py", "hello/deep/test2.py", ".env", ".git/config", "node_modules/x/i.js", "src/__pycache__/m.pyc"} {
		write(f)
	}
	if runtime.GOOS != "windows" {
		must(t, os.Symlink(filepath.Join(root, "hello"), filepath.Join(root, "link")))
	}
	got, err := Files{root: root}.ListFiles()
	must(t, err)
	want := []string{".env", "a.cpp", "hello/deep/test2.py", "hello/test.py"}
	if !slices.Equal(got.Files, want) || got.Truncated {
		t.Fatalf("files = %v (truncated %v), want %v", got.Files, got.Truncated, want)
	}
}

func TestListFilesTruncates(t *testing.T) {
	if testing.Short() {
		t.Skip("writes many files")
	}
	root := newRoot(t)
	for i := range MaxListedFiles + 5 {
		must(t, os.WriteFile(filepath.Join(root, "f"+strconv.Itoa(i)), nil, 0o644))
	}
	got, err := Files{root: root}.ListFiles()
	must(t, err)
	if !got.Truncated || len(got.Files) != MaxListedFiles {
		t.Fatalf("got %d files, truncated %v", len(got.Files), got.Truncated)
	}
}
