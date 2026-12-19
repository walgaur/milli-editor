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
