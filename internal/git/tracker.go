package git

import (
	"context"
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/fsnotify/fsnotify"

	"milli/internal/api"
)

const (
	// settle is how long after a change the status is looked at (changes come in bursts).
	settle = 250 * time.Millisecond
	// every is how often it's looked at anyway while someone listens: changes in folders
	// milli doesn't watch (it watches only those shown in the explorer) are seen too.
	every = 5 * time.Second
	// slowAfter: a status that took this long is looked at less often.
	slowAfter = time.Second
)

// Tracker keeps the open folder's git status current and tells subscribers when it
// changes. It looks again when files change (the folder watcher's events), when git's own
// files change (a commit or checkout in a terminal), and every few seconds while anyone
// listens.
type Tracker struct {
	root    func() string
	enabled func() bool
	log     *slog.Logger
	touch   chan struct{}

	refreshing sync.Mutex // one refresh at a time

	mu      sync.Mutex
	subs    map[chan api.GitStatus]struct{}
	status  api.GitStatus
	repo    *Repo
	repoFor string // the folder repo was found for
	renames map[string]string
	gitW    *fsnotify.Watcher
	watched []string
	slow    bool
}

// NewTracker starts a tracker for the folder root() returns. enabled() false (the
// setting is off) makes the status empty. changes are the folder watcher's events.
func NewTracker(root func() string, enabled func() bool, changes func() (<-chan api.FSEvent, func()), log *slog.Logger) *Tracker {
	t := &Tracker{
		root:    root,
		enabled: enabled,
		log:     log,
		touch:   make(chan struct{}, 1),
		subs:    map[chan api.GitStatus]struct{}{},
		status:  emptyStatus(),
	}
	if w, err := fsnotify.NewWatcher(); err == nil {
		t.gitW = w
	}
	events, _ := changes()
	go func() {
		for range events {
			t.Touch()
		}
	}()
	go t.loop()
	return t
}

func emptyStatus() api.GitStatus { return api.GitStatus{Files: map[string]string{}} }

// Touch asks for a fresh look soon.
func (t *Tracker) Touch() {
	select {
	case t.touch <- struct{}{}:
	default:
	}
}

// Status returns the last status.
func (t *Tracker) Status() api.GitStatus {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.status
}

// Subscribe returns a channel of statuses (the current one first) and a function to stop.
func (t *Tracker) Subscribe() (<-chan api.GitStatus, func()) {
	ch := make(chan api.GitStatus, 4)
	t.mu.Lock()
	t.subs[ch] = struct{}{}
	ch <- t.status
	t.mu.Unlock()
	t.Touch()
	return ch, func() {
		t.mu.Lock()
		delete(t.subs, ch)
		t.mu.Unlock()
	}
}

// Original returns what a file (relative to the open folder) was in the last commit; for
// a renamed file, what it was under its old name.
func (t *Tracker) Original(ctx context.Context, rel string) (Original, error) {
	t.mu.Lock()
	repo := t.repo
	if from := t.renames[rel]; from != "" {
		rel = from
	}
	t.mu.Unlock()
	if repo == nil {
		return Original{}, nil
	}
	return repo.Original(ctx, rel)
}

func (t *Tracker) loop() {
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	var gitEvents <-chan fsnotify.Event
	if t.gitW != nil {
		gitEvents = t.gitW.Events
	}
	slowTicks := 0
	for {
		select {
		case <-t.touch:
		case <-gitEvents:
		case <-ticker.C:
			t.mu.Lock()
			listening, slow := len(t.subs) > 0, t.slow
			t.mu.Unlock()
			if !listening {
				continue
			}
			if slow { // a slow repository: every 30 s instead of 5
				if slowTicks++; slowTicks%6 != 0 {
					continue
				}
			}
		}
		// Let a burst of changes finish.
		timer := time.NewTimer(settle)
	settle:
		for {
			select {
			case <-t.touch:
			case <-gitEvents:
			case <-timer.C:
				break settle
			}
		}
		t.refresh()
	}
}

// Refresh looks at the status now and returns it (subscribers hear of a change too).
func (t *Tracker) Refresh() api.GitStatus {
	t.refresh()
	return t.Status()
}

func (t *Tracker) refresh() {
	t.refreshing.Lock()
	defer t.refreshing.Unlock()
	ctx := context.Background()
	root := t.root()
	t.mu.Lock()
	repo, repoFor := t.repo, t.repoFor
	t.mu.Unlock()
	// Look for the repository when the folder changes, and again while there is none but
	// a .git has appeared (git init or a clone inside the open folder).
	if root != repoFor || (repo == nil && root != "" && gitEntryAbove(root)) {
		repo = nil
		if root != "" {
			found, err := Find(ctx, root)
			if err != nil && err != ErrNoGit {
				t.log.Debug("find git repository", "err", err)
			}
			repo = found
		}
		t.watchGit(repo)
		t.mu.Lock()
		t.repo, t.repoFor = repo, root
		t.mu.Unlock()
	}

	status := emptyStatus()
	renames := map[string]string{}
	slow := false
	if repo != nil && (t.enabled == nil || t.enabled()) {
		start := time.Now()
		changes, err := repo.Status(ctx)
		slow = time.Since(start) > slowAfter
		if err != nil {
			t.log.Debug("git status", "err", err)
		} else {
			status.Repo = true
			for p, c := range changes {
				status.Files[p] = c.Code
				if c.From != "" {
					renames[p] = c.From
				}
			}
		}
	}

	t.mu.Lock()
	changed := status.Repo != t.status.Repo || !maps.Equal(status.Files, t.status.Files)
	t.status, t.renames, t.slow = status, renames, slow
	subs := make([]chan api.GitStatus, 0, len(t.subs))
	for ch := range t.subs {
		subs = append(subs, ch)
	}
	t.mu.Unlock()
	if !changed {
		return
	}
	for _, ch := range subs {
		select {
		case ch <- status:
		default: // a slow subscriber gets the next one
		}
	}
}

// watchGit watches git's own files: the index, HEAD and branches change when a commit,
// checkout, add or stash happens outside milli.
// gitEntryAbove reports whether dir or a folder above it has a .git (a folder, or a file
// for worktrees and submodules). Cheaper than asking git every few seconds.
func gitEntryAbove(dir string) bool {
	for {
		if _, err := os.Lstat(filepath.Join(dir, ".git")); err == nil {
			return true
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return false
		}
		dir = parent
	}
}

func (t *Tracker) watchGit(repo *Repo) {
	if t.gitW == nil {
		return
	}
	for _, d := range t.watched {
		_ = t.gitW.Remove(d)
	}
	t.watched = nil
	if repo == nil {
		return
	}
	for _, d := range []string{repo.GitDir, filepath.Join(repo.GitDir, "refs", "heads")} {
		if err := t.gitW.Add(d); err == nil {
			t.watched = append(t.watched, d)
		}
	}
}
