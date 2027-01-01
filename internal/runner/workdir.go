package runner

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"syscall"
)

// runsFolder is the folder that holds each run's own folder. The system's cleaner of /tmp
// deletes what nobody used for some days (10 on Fedora), this folder too; it leaves one
// alone that's locked, so Milli holds a lock on it. Other cleaners may not look at the lock:
// a folder that's gone is made again.
type runsFolder struct {
	mu   sync.Mutex
	dir  string
	lock *os.File // nil: Config.TempRoot, which is the caller's to look after
}

// open prepares the folder (runsRoot) and locks it. Called with mu held, or before use.
func (f *runsFolder) open() error {
	dir, err := runsRoot()
	if err != nil {
		return err
	}
	if f.lock != nil {
		_ = f.lock.Close()
	}
	f.dir = dir
	if f.lock, err = os.Open(dir); err != nil {
		return fmt.Errorf("open the runs folder: %w", err)
	}
	// Shared: another Milli of this user's may hold it too. Without the lock Milli works.
	_ = syscall.Flock(int(f.lock.Fd()), syscall.LOCK_SH|syscall.LOCK_NB)
	return nil
}

// newRun makes the folder of a new run.
func (f *runsFolder) newRun() (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	// Gone, or another user's in its place.
	if f.lock != nil && !ownPrivateDir(f.dir, os.Getuid()) {
		if err := f.open(); err != nil {
			return "", err
		}
	}
	return os.MkdirTemp(f.dir, "run-")
}

// runsRoot prepares the folder that holds each run's files (the source, the compiled
// program, files the program writes) and returns it. Leftovers of earlier runs are
// removed.
//
// It is $TMPDIR/milli-runs-<uid>: one per user, so two users' Milli don't fight over it.
// An existing folder is used only if it is a real folder (not a symlink), owned by this
// user and closed to others; otherwise another local user could have made it and could
// swap a compiled program before it runs. In that case a fresh, random folder is used.
func runsRoot() (string, error) {
	uid := os.Getuid()
	dir := filepath.Join(os.TempDir(), "milli-runs-"+strconv.Itoa(uid))
	err := os.Mkdir(dir, 0o700)
	if err == nil || (errors.Is(err, fs.ErrExist) && ownPrivateDir(dir, uid)) {
		return dir, emptyDir(dir)
	}
	if !errors.Is(err, fs.ErrExist) {
		return "", fmt.Errorf("create the runs folder: %w", err)
	}
	dir, err = os.MkdirTemp("", "milli-runs-"+strconv.Itoa(uid)+"-")
	if err != nil {
		return "", fmt.Errorf("create the runs folder: %w", err)
	}
	return dir, nil
}

// ownPrivateDir reports whether dir is a folder (not a symlink to one) owned by uid that
// nobody else can read or write.
func ownPrivateDir(dir string, uid int) bool {
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() || info.Mode().Perm()&0o077 != 0 {
		return false
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	return ok && int(st.Uid) == uid
}

// emptyDir removes everything inside dir, keeping dir itself.
func emptyDir(dir string) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return fmt.Errorf("clean the runs folder: %w", err)
	}
	for _, e := range entries {
		if err := os.RemoveAll(filepath.Join(dir, e.Name())); err != nil {
			return fmt.Errorf("clean the runs folder: %w", err)
		}
	}
	return nil
}
