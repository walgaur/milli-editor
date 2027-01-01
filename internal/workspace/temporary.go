package workspace

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// Temporary files: when no folder is chosen, files live in a private directory in the OS
// temp dir that exists only while milli runs. Layout:
//
//	<tmp>/milli-temp-XXXX/       0700, removed when milli ends
//	    owner                     PID of the milli process that owns it
//	    files/                    the workspace root
//
// Milli restarting in place as a new version (internal/update) isn't a stop: the process
// id stays, and the new version takes the folder over (ownTemporary).
//
// A milli that crashes can't remove its folder: its cleaner does (SetCleaner, internal/cli),
// and the next start removes what even that left (cleanStaleTemporary).
const (
	tempPrefix    = "milli-temp-"
	tempOwnerFile = "owner"
	tempFilesDir  = "files"
	// A directory without a readable owner file is only removed once it is this old (it may
	// belong to a milli that is starting right now).
	tempOrphanAge = time.Minute
)

// createTemporary makes a new temporary directory and returns its base and files root.
func createTemporary() (base, root string, err error) {
	base, err = os.MkdirTemp("", tempPrefix) // mode 0700
	if err != nil {
		return "", "", fmt.Errorf("create temporary folder: %w", err)
	}
	// Symlinks resolved, like every workspace root (e.g. a symlinked /tmp).
	if real, err := filepath.EvalSymlinks(base); err == nil {
		base = real
	}
	if err := os.WriteFile(filepath.Join(base, tempOwnerFile), []byte(strconv.Itoa(os.Getpid())), 0o600); err != nil {
		_ = os.RemoveAll(base)
		return "", "", fmt.Errorf("create temporary folder: %w", err)
	}
	root = filepath.Join(base, tempFilesDir)
	if err := os.Mkdir(root, 0o700); err != nil {
		_ = os.RemoveAll(base)
		return "", "", fmt.Errorf("create temporary folder: %w", err)
	}
	return base, root, nil
}

// ownTemporary finds a temporary folder this process already owns: Milli restarted in
// place as a new version (same process id), and these are the files the user had. Process
// ids are no secret, so the folder must be Milli's own as createTemporary made it: a real
// folder (not a link) owned by this user and private to it, with the owner file and files/
// the same. Another user could otherwise put one there for Milli to take.
func ownTemporary() (base, root string, ok bool) {
	matches, _ := filepath.Glob(filepath.Join(os.TempDir(), tempPrefix+"*"))
	for _, dir := range matches {
		if !privateDir(dir) {
			continue
		}
		owner := filepath.Join(dir, tempOwnerFile)
		if info, err := os.Lstat(owner); err != nil || !info.Mode().IsRegular() || !ownedByMe(info) {
			continue
		}
		data, err := os.ReadFile(owner)
		if err != nil || strings.TrimSpace(string(data)) != strconv.Itoa(os.Getpid()) {
			continue
		}
		files := filepath.Join(dir, tempFilesDir)
		if !privateDir(files) {
			continue
		}
		// The temp folder itself may be reached through a link (a symlinked /tmp): like
		// every workspace root, the path has its links resolved.
		if real, err := filepath.EvalSymlinks(dir); err == nil {
			dir, files = real, filepath.Join(real, tempFilesDir)
		}
		return dir, files, true
	}
	return "", "", false
}

// privateDir reports whether dir is a folder (not a link) owned by this user that nobody
// else can read or write (as os.MkdirTemp makes them).
func privateDir(dir string) bool {
	info, err := os.Lstat(dir)
	return err == nil && info.IsDir() && info.Mode().Perm()&0o077 == 0 && ownedByMe(info)
}

// KeptTemporary reports whether this process has a temporary folder from before it
// restarted in place as a new version.
func KeptTemporary() bool {
	_, _, ok := ownTemporary()
	return ok
}

// DeleteTemporary deletes the temporary folder base of the milli that had process id pid
// and has ended. One that isn't there any more is no error.
func DeleteTemporary(base string, pid int) error {
	if _, err := os.Lstat(base); errors.Is(err, os.ErrNotExist) {
		return nil
	}
	owner, err := os.ReadFile(filepath.Join(base, tempOwnerFile))
	if !strings.HasPrefix(filepath.Base(base), tempPrefix) || !privateDir(base) ||
		err != nil || strings.TrimSpace(string(owner)) != strconv.Itoa(pid) {
		return fmt.Errorf("%s isn't the temporary folder of process %d", base, pid)
	}
	// A program that's just being ended may still write a file: try again.
	for try := 1; ; try++ {
		if err = os.RemoveAll(base); err == nil || try == 5 {
			return err
		}
		time.Sleep(200 * time.Millisecond)
	}
}

// TemporaryGone reports whether path is a file in a temporary folder that no longer exists.
func TemporaryGone(path string) bool {
	for dir := filepath.Dir(path); dir != filepath.Dir(dir); dir = filepath.Dir(dir) {
		if filepath.Base(dir) == tempFilesDir && strings.HasPrefix(filepath.Base(filepath.Dir(dir)), tempPrefix) {
			_, err := os.Lstat(dir)
			return errors.Is(err, os.ErrNotExist)
		}
	}
	return false
}

// cleanStaleTemporary removes temporary folders left behind by a milli that didn't stop
// cleanly and whose cleaner didn't either (both killed, power loss). Folders of a running
// milli are kept.
func cleanStaleTemporary() {
	matches, _ := filepath.Glob(filepath.Join(os.TempDir(), tempPrefix+"*"))
	for _, base := range matches {
		info, err := os.Lstat(base)
		if err != nil || !info.IsDir() || !ownedByMe(info) {
			continue
		}
		data, err := os.ReadFile(filepath.Join(base, tempOwnerFile))
		if err != nil {
			if time.Since(info.ModTime()) > tempOrphanAge {
				_ = os.RemoveAll(base)
			}
			continue
		}
		pid, err := strconv.Atoi(strings.TrimSpace(string(data)))
		if err != nil || pid != os.Getpid() && !processAlive(pid) {
			_ = os.RemoveAll(base)
		}
	}
}

// countFiles counts the regular files under dir (for the shutdown message).
func countFiles(dir string) int {
	n := 0
	_ = filepath.WalkDir(dir, func(_ string, d os.DirEntry, err error) error {
		if err == nil && d.Type().IsRegular() {
			n++
		}
		return nil
	})
	return n
}
