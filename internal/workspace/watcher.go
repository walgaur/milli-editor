package workspace

import (
	"cmp"
	"fmt"
	"log/slog"
	"maps"
	"slices"
	"sync"
	"time"

	"github.com/fsnotify/fsnotify"

	"milli/internal/api"
)

const (
	debounceDelay = 100 * time.Millisecond
	subBuffer     = 256
)

// Watcher watches directories of the open folder and broadcasts change events.
// Directories are watched lazily: the root plus every directory listed via Tree, so
// huge folders don't exhaust OS watch limits.
type Watcher struct {
	fsw *fsnotify.Watcher
	log *slog.Logger

	mu      sync.Mutex
	root    string
	subs    map[chan api.FSEvent]struct{}
	pending map[string]string // rel path → event type, flushed after debounceDelay
	timer   *time.Timer
}

// NewWatcher starts an fsnotify watcher.
func NewWatcher(log *slog.Logger) (*Watcher, error) {
	fsw, err := fsnotify.NewWatcher()
	if err != nil {
		return nil, fmt.Errorf("start file watcher: %w", err)
	}
	w := &Watcher{fsw: fsw, log: log, subs: map[chan api.FSEvent]struct{}{}, pending: map[string]string{}}
	go w.loop()
	return w, nil
}

// SetRoot drops all watches and starts watching a new root.
func (w *Watcher) SetRoot(root string) {
	w.mu.Lock()
	w.root = root
	w.pending = map[string]string{}
	w.mu.Unlock()
	for _, p := range w.fsw.WatchList() {
		_ = w.fsw.Remove(p)
	}
	w.Watch(root)
}

// Watch adds a directory (no-op if already watched).
func (w *Watcher) Watch(dir string) {
	if err := w.fsw.Add(dir); err != nil {
		w.log.Debug("watch directory", "dir", dir, "err", err)
	}
}

// Subscribe returns a channel of events and a function to unsubscribe.
func (w *Watcher) Subscribe() (<-chan api.FSEvent, func()) {
	ch := make(chan api.FSEvent, subBuffer)
	w.mu.Lock()
	w.subs[ch] = struct{}{}
	w.mu.Unlock()
	return ch, func() {
		w.mu.Lock()
		delete(w.subs, ch)
		w.mu.Unlock()
	}
}

// Close stops the watcher.
func (w *Watcher) Close() error { return w.fsw.Close() }

func (w *Watcher) loop() {
	for {
		select {
		case ev, ok := <-w.fsw.Events:
			if !ok {
				return
			}
			w.handle(ev)
		case err, ok := <-w.fsw.Errors:
			if !ok {
				return
			}
			w.log.Warn("file watcher error", "err", err)
		}
	}
}

func (w *Watcher) handle(ev fsnotify.Event) {
	var typ string
	switch {
	case ev.Has(fsnotify.Create):
		typ = api.EventCreated
	case ev.Has(fsnotify.Remove), ev.Has(fsnotify.Rename):
		typ = api.EventDeleted // the new name of a rename arrives as Create
	case ev.Has(fsnotify.Write):
		typ = api.EventChanged
	default:
		return // chmod
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	rel, ok := toRel(w.root, ev.Name)
	if !ok || rel == "" {
		return
	}
	// A file created and then written within the window is still just "created".
	if prev := w.pending[rel]; !(prev == api.EventCreated && typ == api.EventChanged) {
		w.pending[rel] = typ
	}
	if w.timer == nil {
		w.timer = time.AfterFunc(debounceDelay, w.flush)
	}
}

// eventOrder sends deletions before creations so a rename (old deleted, new created)
// is applied in a sensible order by clients.
var eventOrder = map[string]int{api.EventDeleted: 0, api.EventCreated: 1, api.EventChanged: 2}

func (w *Watcher) flush() {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.timer = nil
	events := make([]api.FSEvent, 0, len(w.pending))
	for _, rel := range slices.Sorted(maps.Keys(w.pending)) {
		events = append(events, api.FSEvent{Type: w.pending[rel], Path: rel})
	}
	clear(w.pending)
	slices.SortStableFunc(events, func(a, b api.FSEvent) int {
		return cmp.Compare(eventOrder[a.Type], eventOrder[b.Type])
	})
	for ch := range w.subs {
		for _, e := range events {
			select {
			case ch <- e:
			default: // slow subscriber; drop rather than block the watcher
			}
		}
	}
}
