package workspace

import (
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"milli/internal/api"
	"milli/internal/testenv"
)

func newRoot(t *testing.T) string {
	t.Helper()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return root
}

func TestResolve(t *testing.T) {
	root := newRoot(t)
	outside := newRoot(t)
	must(t, os.MkdirAll(filepath.Join(root, "sub"), 0o755))
	must(t, os.WriteFile(filepath.Join(outside, "secret"), []byte("x"), 0o600))
	symlinks := os.Symlink(outside, filepath.Join(root, "escape")) == nil
	if symlinks {
		must(t, os.Symlink(filepath.Join(root, "sub"), filepath.Join(root, "inner")))
	}

	tests := []struct {
		name     string
		rel      string
		want     string // relative to root; "" with wantErr unset means root
		wantErr  error
		needLink bool
	}{
		{name: "root empty", rel: "", want: ""},
		{name: "root dot", rel: ".", want: ""},
		{name: "simple", rel: "a.c", want: "a.c"},
		{name: "nested", rel: "sub/a.c", want: filepath.Join("sub", "a.c")},
		{name: "dot segment ok", rel: "./sub/./a.c", want: filepath.Join("sub", "a.c")},
		{name: "non-existing deep", rel: "x/y/z.c", want: filepath.Join("x", "y", "z.c")},
		{name: "absolute unix", rel: "/etc/passwd", wantErr: ErrInvalidPath},
		{name: "backslash is part of a name", rel: `\windows`, want: `\windows`},
		{name: "dotdot", rel: "../x", wantErr: ErrInvalidPath},
		{name: "dotdot middle", rel: "sub/../../x", wantErr: ErrInvalidPath},
		{name: "backslashes are part of a name", rel: `sub\..\..\x`, want: `sub\..\..\x`},
		{name: "dotdot that stays inside", rel: "sub/../a.c", wantErr: ErrInvalidPath},
		{name: "nul byte", rel: "a\x00b", wantErr: ErrInvalidPath},
		{name: "symlink escape", rel: "escape/secret", wantErr: ErrInvalidPath, needLink: true},
		{name: "symlink escape dir", rel: "escape", wantErr: ErrInvalidPath, needLink: true},
		{name: "symlink escape new file", rel: "escape/new.c", wantErr: ErrInvalidPath, needLink: true},
		{name: "symlink inside ok", rel: "inner/a.c", want: filepath.Join("inner", "a.c"), needLink: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if tt.needLink && !symlinks {
				testenv.Need(t, "symlinks", "symlinks not supported")
			}
			got, err := Resolve(root, tt.rel)
			if tt.wantErr != nil {
				if !errors.Is(err, tt.wantErr) {
					t.Fatalf("Resolve(%q) err = %v, want %v", tt.rel, err, tt.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatalf("Resolve(%q) unexpected err: %v", tt.rel, err)
			}
			if want := filepath.Join(root, tt.want); got != want {
				t.Fatalf("Resolve(%q) = %q, want %q", tt.rel, got, want)
			}
		})
	}
}

func TestFileOperations(t *testing.T) {
	root := newRoot(t)
	f := Files{root: root}

	v, err := f.CreateFile("main.c")
	must(t, err)
	if _, err := f.CreateFile("main.c"); !errors.Is(err, ErrExists) {
		t.Fatalf("duplicate create err = %v", err)
	}
	if _, err := f.CreateFile("nodir/x.c"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("create in missing dir err = %v", err)
	}
	must(t, f.CreateDir("src"))
	if err := f.CreateDir("src"); !errors.Is(err, ErrExists) {
		t.Fatalf("duplicate mkdir err = %v", err)
	}

	saved, err := f.Save("main.c", "int main(){}", v.Version)
	must(t, err)
	got, err := f.Read("main.c")
	must(t, err)
	if got.Content != "int main(){}" || got.Version != saved.Version {
		t.Fatalf("read back %+v, saved %+v", got, saved)
	}

	// Conflict: the file changed on disk after we read it.
	must(t, os.WriteFile(filepath.Join(root, "main.c"), []byte("external"), 0o644))
	if _, err := f.Save("main.c", "mine", saved.Version); !errors.Is(err, ErrConflict) {
		t.Fatalf("stale save err = %v, want conflict", err)
	}
	// Empty base version overwrites.
	if _, err := f.Save("main.c", "mine", ""); err != nil {
		t.Fatal(err)
	}

	tree, _, err := f.Tree("")
	must(t, err)
	if len(tree.Entries) != 2 || tree.Entries[0].Name != "src" || tree.Entries[0].Type != "dir" || tree.Entries[1].Path != "main.c" {
		t.Fatalf("tree = %+v", tree.Entries)
	}

	must(t, f.Rename("main.c", "src/app.c"))
	if _, err := f.Read("src/app.c"); err != nil {
		t.Fatal(err)
	}
	_, err = f.CreateFile("other.c")
	must(t, err)
	if err := f.Rename("other.c", "src/app.c"); !errors.Is(err, ErrExists) {
		t.Fatalf("rename onto existing err = %v", err)
	}
	if err := f.Rename("src", "src/inner"); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("rename into self err = %v", err)
	}
	sub, _, err := f.Tree("src")
	must(t, err)
	if len(sub.Entries) != 1 || sub.Entries[0].Path != "src/app.c" {
		t.Fatalf("subtree = %+v", sub)
	}

	must(t, f.Delete("src"))
	if _, err := f.Read("src/app.c"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("read deleted err = %v", err)
	}
	if err := f.Delete("src"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("delete missing err = %v", err)
	}
	for _, rel := range []string{"", ".", "/"} {
		if err := f.Delete(rel); !errors.Is(err, ErrInvalidPath) {
			t.Fatalf("delete root %q err = %v", rel, err)
		}
	}
}

func TestReadConstraints(t *testing.T) {
	root := newRoot(t)
	f := Files{root: root}
	must(t, os.WriteFile(filepath.Join(root, "bin"), []byte{0x7f, 'E', 'L', 'F', 0, 1}, 0o644))
	must(t, os.WriteFile(filepath.Join(root, "latin1"), []byte{'c', 0xe9}, 0o644))
	must(t, os.WriteFile(filepath.Join(root, "big"), []byte(strings.Repeat("a", MaxFileSize+1)), 0o644))
	must(t, os.WriteFile(filepath.Join(root, "ok.py"), []byte("print('é')\n"), 0o644))
	must(t, os.Mkdir(filepath.Join(root, "d"), 0o755))

	tests := []struct {
		rel     string
		wantErr error
	}{
		{"bin", ErrBinary},
		{"latin1", ErrBinary},
		{"big", ErrTooLarge},
		{"missing", ErrNotFound},
		{"d", ErrIsDir},
		{"ok.py", nil},
	}
	for _, tt := range tests {
		t.Run(tt.rel, func(t *testing.T) {
			_, err := f.Read(tt.rel)
			if !errors.Is(err, tt.wantErr) && !(tt.wantErr == nil && err == nil) {
				t.Fatalf("Read(%q) err = %v, want %v", tt.rel, err, tt.wantErr)
			}
		})
	}
}

// A named pipe in the folder (a hostile archive's main.cpp, say): opening or saving it is
// refused at once instead of waiting for ever for the pipe's other end.
func TestNamedPipeIsRefused(t *testing.T) {
	root := newRoot(t)
	f := Files{root: root}
	if err := syscall.Mkfifo(filepath.Join(root, "main.cpp"), 0o644); err != nil {
		testenv.Need(t, "fifo", "no named pipes here: "+err.Error())
	}
	must(t, os.Link(filepath.Join(root, "main.cpp"), filepath.Join(root, "same.cpp"))) // written in place
	for name, op := range map[string]func() error{
		"read":                    func() error { _, err := f.Read("main.cpp"); return err },
		"save, checking":          func() error { _, err := f.Save("main.cpp", "x", "abc"); return err },
		"save over a hard-linked": func() error { _, err := f.Save("same.cpp", "x", ""); return err },
	} {
		done := make(chan error, 1)
		go func() { done <- op() }()
		select {
		case err := <-done:
			if !errors.Is(err, ErrNotAFile) {
				t.Errorf("%s: %v, want ErrNotAFile", name, err)
			}
		case <-time.After(5 * time.Second):
			t.Fatalf("%s: waited on the pipe", name)
		}
	}
}

func TestBrowse(t *testing.T) {
	root := newRoot(t)
	must(t, os.Mkdir(filepath.Join(root, "b"), 0o755))
	must(t, os.Mkdir(filepath.Join(root, "A"), 0o755))
	must(t, os.Mkdir(filepath.Join(root, ".hidden"), 0o755))
	must(t, os.WriteFile(filepath.Join(root, "file.txt"), nil, 0o644))

	res, err := Browse(root)
	must(t, err)
	if len(res.Entries) != 2 || res.Entries[0].Name != "A" || res.Entries[1].Name != "b" {
		t.Fatalf("entries = %+v", res.Entries)
	}
	if res.Parent != filepath.Dir(root) {
		t.Fatalf("parent = %q", res.Parent)
	}
	if _, err := Browse("relative/path"); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("relative browse err = %v", err)
	}
}

func TestServiceInitAndWatcher(t *testing.T) {
	root := newRoot(t)
	w, err := NewWatcher(slog.New(slog.NewTextHandler(io.Discard, nil)))
	must(t, err)
	defer w.Close()
	store := &memStore{}
	svc := NewService(store, w)
	store.st.LastFolder = root
	must(t, svc.Init())
	if svc.Root() != root {
		t.Fatalf("root = %q, want %q", svc.Root(), root)
	}

	events, unsub := svc.Events()
	defer unsub()
	_, err = svc.CreateFile("new.c")
	must(t, err)
	expectEvent(t, events, api.FSEvent{Type: api.EventCreated, Path: "new.c"})

	must(t, os.WriteFile(filepath.Join(root, "new.c"), []byte("x"), 0o644))
	expectEvent(t, events, api.FSEvent{Type: api.EventChanged, Path: "new.c"})

	// Subdirectories are watched once listed.
	must(t, svc.CreateDir("sub"))
	expectEvent(t, events, api.FSEvent{Type: api.EventCreated, Path: "sub"})
	_, err = svc.Tree("sub")
	must(t, err)
	must(t, os.WriteFile(filepath.Join(root, "sub", "x.py"), []byte("x"), 0o644))
	expectEvent(t, events, api.FSEvent{Type: api.EventCreated, Path: "sub/x.py"})

	must(t, svc.Delete("new.c"))
	expectEvent(t, events, api.FSEvent{Type: api.EventDeleted, Path: "new.c"})
}

func TestServiceOpenRejectsFile(t *testing.T) {
	root := newRoot(t)
	must(t, os.WriteFile(filepath.Join(root, "f"), nil, 0o644))
	svc := NewService(&memStore{}, nil)
	if err := svc.Open(filepath.Join(root, "f")); !errors.Is(err, ErrNotDir) {
		t.Fatalf("open file err = %v", err)
	}
	if err := svc.Open("rel"); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("open relative err = %v", err)
	}
	if err := svc.Open(filepath.Join(root, "missing")); !errors.Is(err, ErrNotFound) {
		t.Fatalf("open missing err = %v", err)
	}
}

func expectEvent(t *testing.T, ch <-chan api.FSEvent, want api.FSEvent) {
	t.Helper()
	timeout := time.After(3 * time.Second)
	for {
		select {
		case got := <-ch:
			if got == want {
				return
			}
		case <-timeout:
			t.Fatalf("timed out waiting for %+v", want)
		}
	}
}

type memStore struct{ st api.State }

func (m *memStore) RecentFolders() ([]string, string, error) {
	return m.st.RecentFolders, m.st.LastFolder, nil
}
func (m *memStore) SetLastFolder(p string) error { m.st.LastFolder = p; return nil }

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
