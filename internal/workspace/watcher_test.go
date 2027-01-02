package workspace

import (
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"milli/internal/api"
)

// When more changes come at once than a subscriber can take, it is told to look again
// ("resync") instead of silently missing some.
func TestWatcherResyncWhenTooManyChanges(t *testing.T) {
	root := newRoot(t)
	w, err := NewWatcher(slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	w.SetRoot(root)
	events, unsubscribe := w.Subscribe()
	defer unsubscribe()
	for i := range subBuffer + 50 {
		must(t, os.WriteFile(filepath.Join(root, "f"+strconv.Itoa(i)), nil, 0o644))
	}
	deadline := time.After(3 * time.Second)
	for {
		select {
		case e := <-events:
			if e.Type == api.EventResync {
				return
			}
		case <-deadline:
			t.Fatal("no resync after too many changes")
		}
	}
}

// A subscriber that missed a batch (its buffer was full) is told to look again as soon as
// it has room, without waiting for another change; so is everyone when the kernel's queue
// overflowed (changes were lost before Milli saw them).
func TestWatcherResyncWithoutAnotherChange(t *testing.T) {
	root := newRoot(t)
	w, err := NewWatcher(slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	w.SetRoot(root)
	events, unsubscribe := w.Subscribe()
	defer unsubscribe()
	expectResync := func(what string) {
		t.Helper()
		deadline := time.After(3 * time.Second)
		for {
			select {
			case e := <-events:
				if e.Type == api.EventResync {
					return
				}
			case <-deadline:
				t.Fatalf("%s: no resync", what)
			}
		}
	}

	// Full: the buffer is filled and not read, then a change can't fit.
	fillBuffers(w)
	must(t, os.WriteFile(filepath.Join(root, "late"), nil, 0o644))
	time.Sleep(3 * batchWindow) // the batch went out, and didn't fit
	// The subscriber catches up (reading the fillers); no other change comes.
	expectResync("a missed batch")

	w.overflow()
	expectResync("an overflow")
}

// fillBuffers fills every subscriber's buffer, as a page that stopped reading would.
func fillBuffers(w *Watcher) {
	w.mu.Lock()
	defer w.mu.Unlock()
	for ch := range w.subs {
		for len(ch) < cap(ch) {
			ch <- api.FSEvent{Type: api.EventChanged, Path: "filler"}
		}
	}
}

// A folder listed for an older root isn't watched once another folder is open.
func TestWatcherIgnoresFoldersOfAnotherRoot(t *testing.T) {
	a, b := newRoot(t), newRoot(t)
	w, err := NewWatcher(slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	w.SetRoot(b)
	w.Watch(a) // listed just before b was opened
	for _, p := range w.fsw.WatchList() {
		if p == a {
			t.Fatal("a folder of the old root is watched")
		}
	}
}

// watched opens root with a watcher and returns the service and a function that waits for an
// event about path, whatever else comes first.
func watched(t *testing.T, root string) (*Service, func(typ api.FSEventType, path string)) {
	t.Helper()
	w, err := NewWatcher(slog.New(slog.DiscardHandler))
	must(t, err)
	t.Cleanup(func() { _ = w.Close() })
	svc := NewService(&memStore{}, w)
	must(t, svc.Open(root))
	events, unsubscribe := w.Subscribe()
	t.Cleanup(unsubscribe)
	return svc, func(typ api.FSEventType, path string) {
		t.Helper()
		deadline := time.After(3 * time.Second)
		for {
			select {
			case e := <-events:
				if e.Type == typ && e.Path == path {
					return
				}
			case <-deadline:
				t.Fatalf("no %q event for %s", typ, path)
			}
		}
	}
}

// A file opened without its folder ever being listed (Quick Open) is watched too.
func TestWatcherWatchesOpenFiles(t *testing.T) {
	root := newRoot(t)
	file := filepath.Join(root, "src", "deep", "a.c")
	must(t, os.MkdirAll(filepath.Dir(file), 0o755))
	must(t, os.WriteFile(file, []byte("v1"), 0o644))
	svc, expect := watched(t, root)
	_, err := svc.Read("src/deep/a.c")
	must(t, err)
	must(t, os.WriteFile(file, []byte("v2"), 0o644))
	expect(api.EventChanged, "src/deep/a.c")
}

// A folder that's deleted or moved away and comes back is watched again, and those in it.
func TestWatcherFollowsAFolderThatComesBack(t *testing.T) {
	for name, tc := range map[string]struct {
		away, back func(t *testing.T, root string)
	}{
		"deleted": {
			func(t *testing.T, root string) { must(t, os.RemoveAll(filepath.Join(root, "src"))) },
			func(t *testing.T, root string) { must(t, os.MkdirAll(filepath.Join(root, "src", "deep"), 0o755)) },
		},
		"deleted, and back in steps": {
			func(t *testing.T, root string) { must(t, os.RemoveAll(filepath.Join(root, "src"))) },
			func(t *testing.T, root string) {
				must(t, os.Mkdir(filepath.Join(root, "src"), 0o755))
				time.Sleep(3 * batchWindow)
				must(t, os.Mkdir(filepath.Join(root, "src", "deep"), 0o755))
			},
		},
		"moved": {
			func(t *testing.T, root string) {
				must(t, os.Rename(filepath.Join(root, "src"), filepath.Join(root, "old")))
			},
			func(t *testing.T, root string) {
				must(t, os.Rename(filepath.Join(root, "old"), filepath.Join(root, "src")))
			},
		},
	} {
		t.Run(name, func(t *testing.T) {
			root := newRoot(t)
			file := filepath.Join(root, "src", "deep", "a.c")
			must(t, os.MkdirAll(filepath.Dir(file), 0o755))
			must(t, os.WriteFile(file, []byte("v1"), 0o644))
			svc, expect := watched(t, root)
			_, err := svc.Read("src/deep/a.c")
			must(t, err)
			for round := range 2 {
				tc.away(t, root)
				expect(api.EventDeleted, "src")
				tc.back(t, root)
				expect(api.EventCreated, "src")
				time.Sleep(2 * batchWindow)
				fresh := "new" + strconv.Itoa(round) + ".c"
				must(t, os.WriteFile(filepath.Join(root, "src", "deep", fresh), nil, 0o644))
				expect(api.EventCreated, "src/deep/"+fresh)
			}
		})
	}
}
