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
	// settleMax: a burst that never ends (a program writing all the time) still gets a look.
	settleMax = 2 * time.Second
	// every is how often it's looked at anyway while someone listens: changes in folders
	// milli doesn't watch (it watches only those shown in the explorer) are seen too…
	every = 5 * time.Second
	// …but not more often than costShare of the time spent on it allows: a status that
	// took 500 ms is looked at every 10 s, so the look never takes over 5% of a core.
	costShare = 20
)

// Tracker keeps the open folder's git status current and tells subscribers when it
// changes. It looks again when files change (the folder watcher's events), when git's own
// files change (a commit or checkout in a terminal), and every few seconds, but only while
// anyone listens (a page is open): with none, changes wait until one subscribes. However
// changes come, git status never takes over 1/costShare of the time (a build writing files
// all the time doesn't keep it running).
type Tracker struct {
	root    func() string
	enabled func() bool
	log     *slog.Logger
	touch   chan struct{}
	done    chan struct{} // closed by Close
	stopFS  func()        // stops the folder watcher's events

	refreshing sync.Mutex // one refresh at a time

	mu       sync.Mutex
	subs     map[chan api.GitStatus]struct{}
	status   api.GitStatus
	repo     *Repo
	repoFor  string // the folder repo was found for
	renames  map[string]string
	gitW     *fsnotify.Watcher
	watched  []string
	took     time.Duration // how long the last status took…
	lookedAt time.Time     // …and when it started
}

// NewTracker starts a tracker for the folder root() returns. enabled() false (the
// setting is off) makes the status empty. changes are the folder watcher's events.
func NewTracker(root func() string, enabled func() bool, changes func() (<-chan api.FSEvent, func()), log *slog.Logger) *Tracker {
	t := &Tracker{
		root:    root,
		enabled: enabled,
		log:     log,
		touch:   make(chan struct{}, 1),
		done:    make(chan struct{}),
		subs:    map[chan api.GitStatus]struct{}{},
		status:  emptyStatus(),
	}
	if w, err := fsnotify.NewWatcher(); err == nil {
		t.gitW = w
	}
	events, stop := changes()
	t.stopFS = stop
	go func() {
		for {
			select {
			case <-t.done:
				return
			case <-events:
				t.Touch()
			}
		}
	}()
	go t.loop()
	return t
}

// Close stops the tracker.
func (t *Tracker) Close() {
	select {
	case <-t.done:
		return // already
	default:
	}
	close(t.done)
	t.stopFS()
	if t.gitW != nil {
		_ = t.gitW.Close()
	}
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
	ch := make(chan api.GitStatus, 1) // the latest one (refresh)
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

// lookAgain says whether the timer's look is due: a status that took `took` waits at least
// costShare times as long since it started.
func lookAgain(took, since time.Duration) bool { return since >= took*costShare }

func (t *Tracker) loop() {
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	var gitEvents <-chan fsnotify.Event
	var gitErrors <-chan error
	if t.gitW != nil {
		gitEvents, gitErrors = t.gitW.Events, t.gitW.Errors
	}
	for {
		select {
		case <-t.done:
			return
		case err := <-gitErrors: // must be read, or watching stops
			t.log.Debug("git folder watcher", "err", err)
			continue
		case <-t.touch:
		case <-gitEvents:
		case <-ticker.C:
			if !t.due() {
				continue
			}
		}
		if !t.listening() {
			continue // nobody to tell: Subscribe asks for a look
		}
		// Let a burst of changes finish (but not for ever).
		timer := time.NewTimer(settle)
		limit := time.After(settleMax)
	settle:
		for {
			select {
			case <-t.done:
				timer.Stop()
				return
			case <-t.touch:
				timer.Reset(settle)
			case <-gitEvents:
				timer.Reset(settle)
			case <-timer.C:
				break settle
			case <-limit:
				break settle
			}
		}
		// Not more often than its cost allows: a status that took 500 ms waits 10 s.
		if !t.waitUntilDue() {
			return
		}
		if t.listening() {
			t.refresh()
		}
	}
}

// listening reports whether anyone subscribes (a page is open).
func (t *Tracker) listening() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return len(t.subs) > 0
}

// due reports whether a look now keeps git status within its share of the time.
func (t *Tracker) due() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return lookAgain(t.took, time.Since(t.lookedAt))
}

// waitUntilDue waits until a look is due (changes meanwhile are part of it); false if the
// tracker was closed.
func (t *Tracker) waitUntilDue() bool {
	t.mu.Lock()
	wait := t.took*costShare - time.Since(t.lookedAt)
	t.mu.Unlock()
	if wait <= 0 {
		return true
	}
	timer := time.NewTimer(wait)
	defer timer.Stop()
	for {
		select {
		case <-t.done:
			return false
		case <-timer.C:
			return true
		case <-t.touch: // part of the look that's coming
		}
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
	// Look for the repository when the folder changes, again while there is none but a
	// .git has appeared (git init or a clone inside the open folder), and again when its
	// git folder is gone (rm -rf .git; git status would find a repository further up), or the
	// open folder, inside a repository so far, has become one itself (git init).
	if root != repoFor || (repo == nil && root != "" && gitEntryAbove(root)) ||
		(repo != nil && (!exists(repo.GitDir) || repo.Top != root && exists(filepath.Join(root, ".git")))) {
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
	start := time.Now()
	var took time.Duration
	if repo != nil && (t.enabled == nil || t.enabled()) {
		changes, err := repo.Status(ctx)
		took = time.Since(start)
		if err != nil {
			t.log.Debug("git status", "err", err)
			t.mu.Lock()
			t.repoFor = "" // look for the repository again next time
			t.mu.Unlock()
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
	t.status, t.renames, t.took, t.lookedAt = status, renames, took, start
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
		case <-ch: // one it hasn't read yet: only the latest counts
		default:
		}
		ch <- status // never waits: only refresh sends, one at a time
	}
}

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

// exists reports whether path exists.
func exists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

// watchGit watches git's own files: the index, HEAD and branches change when a commit,
// checkout, add or stash happens outside Milli (branches in subfolders, like feature/x,
// are seen by the regular look every few seconds).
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
