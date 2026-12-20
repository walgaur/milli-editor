package workspace

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"milli/internal/api"
)

func openFolder(t *testing.T) (string, *Service) {
	t.Helper()
	root := newRoot(t)
	svc := NewService(&memStore{}, nil)
	must(t, svc.Open(root))
	return root, svc
}

// A folder without a board reads as an empty one; the first save makes .milli and the
// file, and reading it back gives what was saved, with the version the save answered.
func TestBoardFirstSave(t *testing.T) {
	root, svc := openFolder(t)
	b, err := svc.Board()
	must(t, err)
	if b.Content != "" || b.Version != "" || b.Folder != root {
		t.Fatalf("no board yet, got %+v", b)
	}
	if _, err := os.Stat(filepath.Join(root, ".milli")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("reading made .milli")
	}
	v, err := svc.SaveBoard(api.SaveBoard{Folder: svc.Root(), Content: `{"type":"excalidraw"}`})
	must(t, err)
	data, err := os.ReadFile(filepath.Join(root, ".milli", BoardFile))
	must(t, err)
	if string(data) != `{"type":"excalidraw"}` {
		t.Fatalf("file has %q", data)
	}
	b, err = svc.Board()
	must(t, err)
	if b.Content != `{"type":"excalidraw"}` || b.Version != v.Version || v.Version == "" {
		t.Fatalf("read %+v after saving %+v", b, v)
	}
}

// A save from an old version (the board changed on disk, or was made meanwhile) is a
// conflict and leaves the file alone.
func TestBoardConflict(t *testing.T) {
	root, svc := openFolder(t)
	v, err := svc.SaveBoard(api.SaveBoard{Folder: svc.Root(), Content: "one"})
	must(t, err)
	must(t, os.WriteFile(filepath.Join(root, ".milli", BoardFile), []byte("pulled"), 0o644))
	if _, err := svc.SaveBoard(api.SaveBoard{Folder: svc.Root(), Content: "two", BaseVersion: v.Version}); !errors.Is(err, ErrConflict) {
		t.Fatalf("saving over a changed board: %v", err)
	}
	if _, err := svc.SaveBoard(api.SaveBoard{Folder: svc.Root(), Content: "two"}); !errors.Is(err, ErrConflict) {
		t.Fatalf("saving as new over an existing board: %v", err)
	}
	b, err := svc.Board()
	must(t, err)
	if b.Content != "pulled" {
		t.Fatalf("board is %q", b.Content)
	}
	if _, err := svc.SaveBoard(api.SaveBoard{Folder: svc.Root(), Content: "two", BaseVersion: b.Version}); err != nil {
		t.Fatal(err)
	}
}

// The temporary files aren't a folder to keep a board in.
func TestBoardNeedsAFolder(t *testing.T) {
	svc := NewService(&memStore{}, nil)
	t.Cleanup(func() { _, _ = svc.Close() })
	must(t, svc.UseTemporary())
	if _, err := svc.Board(); !errors.Is(err, ErrNoFolder) {
		t.Fatalf("read: %v", err)
	}
	if _, err := svc.SaveBoard(api.SaveBoard{Folder: svc.Root(), Content: "x"}); !errors.Is(err, ErrNoFolder) {
		t.Fatalf("save: %v", err)
	}
}

// A board over the limit isn't saved.
func TestBoardTooLarge(t *testing.T) {
	_, svc := openFolder(t)
	big := strings.Repeat("x", api.MaxBoardBytes+1)
	if _, err := svc.SaveBoard(api.SaveBoard{Folder: svc.Root(), Content: big}); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("got %v", err)
	}
}

// .milli as a link (a cloned repo's, say) isn't followed, and a board that's a link
// isn't read or written through.
func TestBoardLinks(t *testing.T) {
	root, svc := openFolder(t)
	elsewhere := t.TempDir()
	must(t, os.Symlink(elsewhere, filepath.Join(root, ".milli")))
	if _, err := svc.SaveBoard(api.SaveBoard{Folder: svc.Root(), Content: "x"}); err == nil {
		t.Fatal("saved through a linked .milli")
	}
	if _, err := os.Stat(filepath.Join(elsewhere, BoardFile)); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("wrote outside the folder")
	}

	must(t, os.Remove(filepath.Join(root, ".milli")))
	must(t, os.Mkdir(filepath.Join(root, ".milli"), 0o755))
	target := filepath.Join(elsewhere, "secret")
	must(t, os.WriteFile(target, []byte("secret"), 0o644))
	must(t, os.Symlink(target, filepath.Join(root, ".milli", BoardFile)))
	if _, err := svc.Board(); !errors.Is(err, ErrNotAFile) {
		t.Fatalf("read a linked board: %v", err)
	}
	if _, err := svc.SaveBoard(api.SaveBoard{Folder: svc.Root(), Content: "x"}); err == nil {
		t.Fatal("saved over a linked board")
	}
	if data, _ := os.ReadFile(target); string(data) != "secret" {
		t.Fatal("the link's target changed")
	}
}

// A save from a page that read another folder's board (the folder was switched while a
// save waited) isn't written into the folder open now.
func TestBoardOtherFolder(t *testing.T) {
	first, svc := openFolder(t)
	second := newRoot(t)
	must(t, svc.Open(second))
	if _, err := svc.SaveBoard(api.SaveBoard{Folder: first, Content: "x"}); !errors.Is(err, ErrConflict) {
		t.Fatalf("got %v", err)
	}
	if _, err := os.Stat(filepath.Join(second, ".milli")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("wrote into the other folder")
	}
}
