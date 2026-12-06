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
