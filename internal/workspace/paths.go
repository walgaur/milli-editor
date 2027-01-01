// Package workspace manages the open folder (or the temporary files when none is open):
// which folder is open, every file operation the page asks for, and the watcher that tells
// the page about changes made outside Milli. Every path from the page is relative to the
// open folder and is checked never to lead outside it, symlinks included.
//
// Files: workspace.go (Service: the open folder; test cases move with their files),
// temporary.go (the private folder used when none is open; leftovers of a crashed Milli
// cleaned at start, with pid_unix.go), paths.go (path checks), files.go (read, save,
// create, rename, delete), duplicate.go, move.go (temporary files into a folder),
// list.go (tree and quick open), browse.go (the folder picker), reveal.go (show in the
// file manager), board.go (the drawing board's file), watcher.go (fsnotify, batched; "resync" when overrun).
package workspace

import (
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"strings"
)

// Errors returned by workspace operations; the server maps them to API error codes.
var (
	ErrInvalidPath = errors.New("invalid path")
	ErrNotFound    = errors.New("not found")
	ErrExists      = errors.New("already exists")
	ErrConflict    = errors.New("file changed on disk")
	ErrBinary      = errors.New("binary file")
	ErrTooLarge    = errors.New("file too large")
	ErrNotDir      = errors.New("not a directory")
	ErrIsDir       = errors.New("is a directory")
	ErrReadOnly    = errors.New("the file is read-only")
	// ErrNotAFile: a named pipe, a device or a socket. Milli opens only regular files:
	// reading or writing a pipe would wait for ever for the other end.
	ErrNotAFile = errors.New("not a file Milli can open (a named pipe or a device)")
)

// Resolve maps a workspace-relative path to an absolute path under root.
// It rejects absolute paths, ".." segments, and anything that resolves (following
// symlinks) outside root. root must be absolute with symlinks already resolved.
// "" and "." resolve to root itself.
func Resolve(root, rel string) (string, error) {
	if strings.ContainsRune(rel, 0) {
		return "", fmt.Errorf("%w: contains NUL", ErrInvalidPath)
	}
	if rel == "" || rel == "." {
		return root, nil
	}
	if strings.HasPrefix(rel, "/") {
		return "", fmt.Errorf("%w: %q is absolute", ErrInvalidPath, rel)
	}
	for seg := range strings.SplitSeq(rel, "/") {
		if seg == ".." {
			return "", fmt.Errorf("%w: %q contains '..'", ErrInvalidPath, rel)
		}
	}
	abs := filepath.Join(root, rel)
	real, err := evalExisting(abs)
	if err != nil {
		return "", fmt.Errorf("resolve %q: %w", rel, err)
	}
	if !within(root, real) {
		return "", fmt.Errorf("%w: %q leaves the workspace", ErrInvalidPath, rel)
	}
	return abs, nil
}

// evalExisting resolves symlinks in the longest existing prefix of p and appends the
// not-yet-existing remainder (so paths for files about to be created can be checked).
func evalExisting(p string) (string, error) {
	var rest []string
	cur := p
	for {
		real, err := filepath.EvalSymlinks(cur)
		if err == nil {
			return filepath.Join(append([]string{real}, rest...)...), nil
		}
		if !errors.Is(err, os.ErrNotExist) {
			return "", err
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return p, nil
		}
		rest = append([]string{filepath.Base(cur)}, rest...)
		cur = parent
	}
}

// within reports whether p is root or inside it.
func within(root, p string) bool {
	rel, err := filepath.Rel(root, p)
	if err != nil {
		return false
	}
	return rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)))
}

// toRel converts an absolute path under root to the API's "/"-separated relative form.
func toRel(root, abs string) (string, bool) {
	rel, err := filepath.Rel(root, abs)
	if err != nil || !within(root, abs) {
		return "", false
	}
	if rel == "." {
		return "", true
	}
	return filepath.ToSlash(rel), true
}

// isRoot reports whether rel denotes the workspace root ("", ".", "./", "/").
func isRoot(rel string) bool {
	clean := path.Clean(rel)
	return clean == "." || clean == "/"
}
