package workspace

import (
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
//	<tmp>/milli-temp-XXXX/       0700, removed when milli stops
//	    owner                     PID of the milli process that owns it
//	    files/                    the workspace root
//
// Milli restarting in place as a new version (internal/update) isn't a stop: the process
// id stays, and the new version takes the folder over (ownTemporary).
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
// place as a new version (same process id), and these are the files the user had.
func ownTemporary() (base, root string, ok bool) {
	matches, _ := filepath.Glob(filepath.Join(os.TempDir(), tempPrefix+"*"))
	for _, dir := range matches {
		data, err := os.ReadFile(filepath.Join(dir, tempOwnerFile))
		if err != nil || strings.TrimSpace(string(data)) != strconv.Itoa(os.Getpid()) {
			continue
		}
		if real, err := filepath.EvalSymlinks(dir); err == nil {
			dir = real
		}
		files := filepath.Join(dir, tempFilesDir)
		if info, err := os.Stat(files); err == nil && info.IsDir() {
			return dir, files, true
		}
	}
	return "", "", false
}

// cleanStaleTemporary removes temporary folders left behind by a milli that didn't stop
// cleanly (crash, kill, power loss). Folders of a running milli are kept.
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
