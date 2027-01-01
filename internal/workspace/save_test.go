package workspace

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"milli/internal/api"
)

// A save must never leave the folder through a symlink, even one pointing at a file that
// doesn't exist yet (that would create it outside).
func TestSaveThroughSymlinks(t *testing.T) {
	root := newRoot(t)
	outside := newRoot(t)
	f := Files{root: root}
	target := filepath.Join(outside, "authorized_keys")
	must(t, os.Symlink(target, filepath.Join(root, "dangling")))
	must(t, os.Symlink(filepath.Join(outside, "x"), filepath.Join(root, "existing-outside")))
	must(t, os.WriteFile(filepath.Join(outside, "x"), []byte("keep"), 0o644))

	for _, name := range []string{"dangling", "existing-outside"} {
		if _, err := f.Save(name, "pwned", ""); !errors.Is(err, ErrInvalidPath) {
			t.Fatalf("save %s: got %v, want ErrInvalidPath", name, err)
		}
	}
	if _, err := os.Stat(target); !os.IsNotExist(err) {
		t.Fatalf("a file was created outside the folder: %v", err)
	}
	if b, _ := os.ReadFile(filepath.Join(outside, "x")); string(b) != "keep" {
		t.Fatalf("outside file changed: %q", b)
	}

	// A link to a file inside the folder saves into that file and stays a link.
	must(t, os.WriteFile(filepath.Join(root, "real.txt"), []byte("old"), 0o644))
	must(t, os.Symlink("real.txt", filepath.Join(root, "alias.txt")))
	if _, err := f.Save("alias.txt", "new", ""); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(filepath.Join(root, "real.txt")); string(b) != "new" {
		t.Fatalf("real.txt = %q", b)
	}
	if info, _ := os.Lstat(filepath.Join(root, "alias.txt")); info.Mode()&os.ModeSymlink == 0 {
		t.Fatal("alias.txt is no longer a symlink")
	}
}

// Saving replaces the file in one step: permissions and hard links are kept, and no
// temporary file is left behind.
func TestSaveIsAtomicAndKeepsTheFile(t *testing.T) {
	root := newRoot(t)
	f := Files{root: root}
	script := filepath.Join(root, "run.sh")
	must(t, os.WriteFile(script, []byte("echo 1\n"), 0o755))
	if _, err := f.Save("run.sh", "echo 2\n", ""); err != nil {
		t.Fatal(err)
	}
	if info, _ := os.Stat(script); info.Mode().Perm() != 0o755 {
		t.Fatalf("mode = %v, want 0755", info.Mode().Perm())
	}

	must(t, os.WriteFile(filepath.Join(root, "a.txt"), []byte("one"), 0o644))
	must(t, os.Link(filepath.Join(root, "a.txt"), filepath.Join(root, "b.txt")))
	if _, err := f.Save("a.txt", "two", ""); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(filepath.Join(root, "b.txt")); string(b) != "two" {
		t.Fatalf("hard link b.txt = %q, want the saved content", b)
	}

	entries, _ := os.ReadDir(root)
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".milli-tmp-") {
			t.Fatalf("temporary file left behind: %s", e.Name())
		}
	}
}

// A read-only file isn't saved, not even by replacing it, which the folder would allow.
func TestSaveRefusesAReadOnlyFile(t *testing.T) {
	if os.Getuid() == 0 {
		t.Skip("root may write to any file")
	}
	root := newRoot(t)
	f := Files{root: root}
	path := filepath.Join(root, "notes.py")
	must(t, os.WriteFile(path, []byte("old"), 0o444))
	must(t, os.Symlink("notes.py", filepath.Join(root, "link.py")))
	for _, name := range []string{"notes.py", "link.py"} {
		if _, err := f.Save(name, "new", ""); !errors.Is(err, ErrReadOnly) {
			t.Fatalf("save %s: %v, want ErrReadOnly", name, err)
		}
	}
	if b, _ := os.ReadFile(path); string(b) != "old" {
		t.Fatalf("notes.py = %q", b)
	}
	must(t, os.Chmod(path, 0o644))
	if _, err := f.Save("notes.py", "new", ""); err != nil {
		t.Fatalf("writable again: %v", err)
	}
}

// Where no temporary file can be made beside it, a file is written in place.
func TestSaveInPlace(t *testing.T) {
	root := newRoot(t)
	f := Files{root: root}
	locked := filepath.Join(root, "locked")
	must(t, os.Mkdir(locked, 0o755))
	must(t, os.WriteFile(filepath.Join(locked, "a.py"), []byte("a longer old text"), 0o644))
	must(t, os.Chmod(locked, 0o555))
	t.Cleanup(func() { _ = os.Chmod(locked, 0o755) })
	long := strings.Repeat("n", 247) + ".py"
	must(t, os.WriteFile(filepath.Join(root, long), nil, 0o644))
	for _, name := range []string{"locked/a.py", long} {
		if _, err := f.Save(name, "new", ""); err != nil {
			t.Fatalf("save %.20s: %v", name, err)
		}
		if b, _ := os.ReadFile(filepath.Join(root, name)); string(b) != "new" {
			t.Fatalf("%.20s = %q", name, b)
		}
	}
}

// A symlink pointing outside the folder can be renamed and deleted (the link itself;
// what it points to is untouched).
func TestRenameAndDeleteOutsideSymlink(t *testing.T) {
	root := newRoot(t)
	outside := newRoot(t)
	f := Files{root: root}
	target := filepath.Join(outside, "keep.txt")
	must(t, os.WriteFile(target, []byte("keep"), 0o644))
	must(t, os.Symlink(target, filepath.Join(root, "link")))
	if err := f.Rename("link", "renamed"); err != nil {
		t.Fatalf("rename: %v", err)
	}
	if info, err := os.Lstat(filepath.Join(root, "renamed")); err != nil || info.Mode()&os.ModeSymlink == 0 {
		t.Fatalf("renamed link: %v %v", info, err)
	}
	if err := f.Delete("renamed"); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if b, _ := os.ReadFile(target); string(b) != "keep" {
		t.Fatal("the link's target was touched")
	}
	if _, err := os.Lstat(filepath.Join(root, "renamed")); !os.IsNotExist(err) {
		t.Fatal("the link is still there")
	}
}

// Moving the temporary files out removes only what was moved: a symlink it skipped stays.
func TestMoveKeepsWhatItSkipped(t *testing.T) {
	src, dst := newRoot(t), newRoot(t)
	must(t, os.MkdirAll(filepath.Join(src, "sub"), 0o755))
	must(t, os.WriteFile(filepath.Join(src, "sub", "a.c"), []byte("a"), 0o600))
	must(t, os.Symlink("/etc/hostname", filepath.Join(src, "link")))
	items, _, err := planMove(src, dst)
	if err != nil {
		t.Fatal(err)
	}
	if err := moveFiles(items); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(filepath.Join(dst, "sub", "a.c")); string(b) != "a" {
		t.Fatal("not moved")
	}
	if _, err := os.Lstat(filepath.Join(src, "link")); err != nil {
		t.Fatal("the skipped symlink was deleted")
	}
	if _, err := os.Stat(filepath.Join(src, "sub")); !os.IsNotExist(err) {
		t.Fatal("the moved folder is still there")
	}
}

// Saving a file that was deleted: refused if one is there again, else it's made, with the
// folders that went with it.
func TestSaveWhereThereWasNoFile(t *testing.T) {
	root := newRoot(t)
	f := Files{root: root}
	file := filepath.Join(root, "src", "deep", "a.py")
	_, err := f.Save("src/deep/a.py", "mine", api.NoFile)
	must(t, err)
	if data, err := os.ReadFile(file); err != nil || string(data) != "mine" {
		t.Fatalf("%q, %v", data, err)
	}
	must(t, os.WriteFile(file, []byte("theirs"), 0o644))
	if _, err := f.Save("src/deep/a.py", "mine", api.NoFile); !errors.Is(err, ErrConflict) {
		t.Fatalf("got %v, want a conflict", err)
	}
	if data, _ := os.ReadFile(file); string(data) != "theirs" {
		t.Fatalf("overwritten: %q", data)
	}
	// "Overwrite": whatever is there.
	must(t, os.RemoveAll(filepath.Join(root, "src")))
	_, err = f.Save("src/deep/a.py", "mine", "")
	must(t, err)
}
