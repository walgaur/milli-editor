package runner

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"syscall"
)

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
