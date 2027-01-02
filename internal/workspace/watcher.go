package workspace

import (
	"cmp"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"path/filepath"
	"slices"
	"sync"
	"syscall"
	"time"

	"github.com/fsnotify/fsnotify"

	"milli/internal/api"
	"milli/internal/fsutil"
)

const (
	// batchWindow: changes are collected for this long after the first one, then sent
	// together (one event per path, however often it changed meanwhile).
	batchWindow = 100 * time.Millisecond
	// subBuffer is how many events wait for a subscriber; past that it gets "resync".
	subBuffer = 256
)

// Watcher watches folders of the open folder and broadcasts their changes. Folders are
// watched as they are needed (the root, every folder shown in the file tree, the folders of
// open files), not all at once, so a huge folder doesn't run into the system's limit on
// watches.
//
// The system drops a folder's watch when the folder is deleted or moved. One that comes back
// at the same path (a git checkout does this) is watched again: the folders above it are
// watched too, so its creation is seen.
type Watcher struct {
	fsw *fsnotify.Watcher
	log *slog.Logger

	mu        sync.Mutex
	root      string
	gen       int             // changes with the root; a folder listed for an older root isn't watched
	wanted    map[string]bool // the folders asked for, there or not
	subs      map[chan api.FSEvent]*subscriber
	pending   map[string]api.FSEventType // rel path → event type, sent after batchWindow
	timer     *time.Timer
	limitOnce sync.Once
}

type subscriber struct {
	missed bool // events were dropped: it gets a resync as soon as there's room
}

// NewWatcher starts an fsnotify watcher.
func NewWatcher(log *slog.Logger) (*Watcher, error) {
	fsw, err := fsnotify.NewWatcher()
	if err != nil {
		return nil, fmt.Errorf("start file watcher: %w", err)
	}
	w := &Watcher{fsw: fsw, log: log, wanted: map[string]bool{}, subs: map[chan api.FSEvent]*subscriber{}, pending: map[string]api.FSEventType{}}
	go w.loop()
	return w, nil
}

// SetRoot drops all watches and starts watching a new root.
func (w *Watcher) SetRoot(root string) {
	w.mu.Lock()
	w.root = root
	w.gen++
	w.wanted = map[string]bool{}
	w.pending = map[string]api.FSEventType{}
	w.mu.Unlock()
	for _, p := range w.fsw.WatchList() {
		_ = w.fsw.Remove(p)
	}
	w.Watch(root)
}

// Watch adds a folder of the open folder, and those above it (no-op if already watched). It
// may not exist yet: it's watched once it does. A folder that isn't in the current root
// (listed just before another folder was opened) isn't watched.
func (w *Watcher) Watch(dir string) {
	w.mu.Lock()
	root, gen := w.root, w.gen
	if root == "" || !within(root, dir) {
		w.mu.Unlock()
		return
	}
	var dirs []string
	for d := dir; ; d = filepath.Dir(d) {
		w.wanted[d] = true
		dirs = append(dirs, d)
		if d == root {
			break
		}
	}
	w.mu.Unlock()
	// From the top: a folder made meanwhile is either there when its turn comes, or reported
	// by the one above.
	for _, d := range slices.Backward(dirs) {
		w.add(d, gen)
	}
}

// watchAgain watches the wanted folders at or under dir, which was just created.
func (w *Watcher) watchAgain(dir string) {
	w.mu.Lock()
	gen := w.gen
	var dirs []string
	if w.wanted[dir] { // so are all folders above a wanted one
		for d := range w.wanted {
			if within(dir, d) {
				dirs = append(dirs, d)
			}
		}
	}
	w.mu.Unlock()
	slices.Sort(dirs) // from the top, as in Watch
	for _, d := range dirs {
		w.add(d, gen)
	}
}

// add watches one folder, wanted while the root was generation gen's.
func (w *Watcher) add(dir string, gen int) {
	if err := w.fsw.Add(dir); err != nil {
		if errors.Is(err, syscall.ENOSPC) {
			w.limitOnce.Do(func() {
				w.log.Warn("the system's limit on watched folders is reached: changes in more folders won't show until Milli restarts (raise fs.inotify.max_user_watches)")
			})
		} else {
			w.log.Debug("watch folder", "dir", dir, "err", err)
		}
		return
	}
	w.mu.Lock()
	stale := w.gen != gen
	w.mu.Unlock()
	if stale { // the root changed meanwhile
		_ = w.fsw.Remove(dir)
	}
}

// Subscribe returns a channel of events and a function to unsubscribe.
func (w *Watcher) Subscribe() (<-chan api.FSEvent, func()) {
	ch := make(chan api.FSEvent, subBuffer)
	w.mu.Lock()
	w.subs[ch] = &subscriber{}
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
			if errors.Is(err, fsnotify.ErrEventOverflow) {
				w.overflow()
				continue
			}
			w.log.Warn("file watcher error", "err", err)
		}
	}
}

func (w *Watcher) handle(ev fsnotify.Event) {
	var typ api.FSEventType
	switch {
	case ev.Has(fsnotify.Create):
		typ = api.EventCreated
		w.watchAgain(ev.Name)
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
	if !ok || rel == "" || fsutil.IsTemp(filepath.Base(ev.Name)) {
		return // outside the folder, the folder itself, or a save in progress
	}
	// A file created and then written within the window is still just "created".
	if prev := w.pending[rel]; !(prev == api.EventCreated && typ == api.EventChanged) {
		w.pending[rel] = typ
	}
	if w.timer == nil {
		w.timer = time.AfterFunc(batchWindow, w.flush)
	}
}

// overflow: the kernel's queue of changes overflowed, so some were lost before Milli saw
// them. Every subscriber is told to look again.
func (w *Watcher) overflow() {
	w.mu.Lock()
	defer w.mu.Unlock()
	for _, sub := range w.subs {
		sub.missed = true
	}
	if w.timer == nil {
		w.timer = time.AfterFunc(batchWindow, w.flush)
	}
}

// eventOrder sends deletions before creations so a rename (old deleted, new created)
// is applied in a sensible order by clients.
var eventOrder = map[api.FSEventType]int{api.EventDeleted: 0, api.EventCreated: 1, api.EventChanged: 2}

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
	for ch, sub := range w.subs {
		// A subscriber never blocks the watcher: if the batch doesn't fit, it is told to
		// look again instead (now, or once it has read what's waiting).
		room := cap(ch) - len(ch)
		switch {
		case !sub.missed && len(events) <= room:
			for _, e := range events {
				ch <- e
			}
		case room > 0:
			ch <- api.FSEvent{Type: api.EventResync}
			sub.missed = false
		default:
			sub.missed = true
		}
	}
	// One that couldn't be told yet is told once it has room, without waiting for
	// another change to come.
	for _, sub := range w.subs {
		if sub.missed && w.timer == nil {
			w.timer = time.AfterFunc(batchWindow, w.flush)
		}
	}
}
