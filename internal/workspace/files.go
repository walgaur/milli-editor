package workspace

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"syscall"

	"golang.org/x/sys/unix"

	"milli/internal/api"
	"milli/internal/fsutil"
)

// MaxFileSize is the largest file milli opens or saves.
const MaxFileSize = 5 << 20

// hiddenInTree are names never shown in the explorer.
var hiddenInTree = []string{".git", CasesDir}

// Files performs file operations relative to a root directory.
type Files struct {
	root string
}

// Tree lists one level of a directory: directories first, then files, sorted by name.
func (f Files) Tree(rel string) (api.TreeResult, string, error) {
	abs, err := Resolve(f.root, rel)
	if err != nil {
		return api.TreeResult{}, "", err
	}
	entries, err := os.ReadDir(abs)
	if err != nil {
		return api.TreeResult{}, "", mapFSError(err, rel)
	}
	out := api.TreeResult{Path: relOf(f.root, abs), Entries: make([]api.TreeEntry, 0, len(entries))}
	for _, e := range entries {
		if slices.Contains(hiddenInTree, e.Name()) || fsutil.IsTemp(e.Name()) {
			continue
		}
		typ := api.EntryFile
		if isDirEntry(abs, e) {
			typ = api.EntryDir
		}
		out.Entries = append(out.Entries, api.TreeEntry{
			Name: e.Name(),
			Path: joinRel(out.Path, e.Name()),
			Type: typ,
		})
	}
	slices.SortFunc(out.Entries, func(a, b api.TreeEntry) int {
		if a.Type != b.Type {
			if a.Type == api.EntryDir {
				return -1
			}
			return 1
		}
		if c := strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)); c != 0 {
			return c
		}
		return strings.Compare(a.Name, b.Name)
	})
	return out, abs, nil
}

// Read returns a text file's content and version.
func (f Files) Read(rel string) (api.FileContent, error) {
	abs, err := f.resolveFile(rel)
	if err != nil {
		return api.FileContent{}, err
	}
	info, err := os.Stat(abs)
	if err != nil {
		return api.FileContent{}, mapFSError(err, rel)
	}
	if info.IsDir() {
		return api.FileContent{}, fmt.Errorf("%s: %w", rel, ErrIsDir)
	}
	if !info.Mode().IsRegular() {
		return api.FileContent{}, fmt.Errorf("%s: %w", rel, ErrNotAFile)
	}
	if info.Size() > MaxFileSize {
		return api.FileContent{}, fmt.Errorf("%s is %d MB: %w", rel, info.Size()>>20, ErrTooLarge)
	}
	data, err := readLimited(abs)
	if err != nil {
		return api.FileContent{}, mapFSError(err, rel)
	}
	if fsutil.LooksBinary(data) { // editing would corrupt it
		return api.FileContent{}, fmt.Errorf("%s: %w", rel, ErrBinary)
	}
	return api.FileContent{Path: relOf(f.root, abs), Content: string(data), Version: version(data)}, nil
}

// Save writes content if the file on disk still matches baseVersion (api.NoFile: if there's
// none; "": whatever is there). Folders missing on the way to it are made.
func (f Files) Save(rel, content, baseVersion string) (api.FileVersion, error) {
	abs, err := f.resolveFile(rel)
	if err != nil {
		return api.FileVersion{}, err
	}
	if len(content) > MaxFileSize {
		return api.FileVersion{}, fmt.Errorf("%s: %w", rel, ErrTooLarge)
	}
	switch baseVersion {
	case "":
	case api.NoFile:
		if _, err := os.Stat(abs); err == nil {
			return api.FileVersion{}, fmt.Errorf("%s exists: %w", rel, ErrConflict)
		}
	default:
		current, err := readLimited(abs)
		if errors.Is(err, fs.ErrNotExist) {
			return api.FileVersion{}, fmt.Errorf("%s was deleted: %w", rel, ErrConflict)
		}
		if err != nil {
			return api.FileVersion{}, mapFSError(err, rel)
		}
		if version(current) != baseVersion {
			return api.FileVersion{}, fmt.Errorf("%s: %w", rel, ErrConflict)
		}
	}
	target, err := saveTarget(f.root, abs, rel)
	if err != nil {
		return api.FileVersion{}, err
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return api.FileVersion{}, mapFSError(err, rel)
	}
	data := []byte(content)
	if err := writeFile(target, data); err != nil {
		return api.FileVersion{}, mapFSError(err, rel)
	}
	return api.FileVersion{Path: relOf(f.root, abs), Version: version(data)}, nil
}

// saveTarget is the file a save writes: abs itself, or for a symlink the file it points
// to. That file must exist inside root, so a link (say, in a downloaded project) can't
// carry a save out of the folder; following a link to a missing file would create it.
func saveTarget(root, abs, rel string) (string, error) {
	info, err := os.Lstat(abs)
	if err != nil || info.Mode()&fs.ModeSymlink == 0 {
		return abs, nil // a new file, or a plain one; Resolve checked its folders
	}
	real, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return "", fmt.Errorf("%w: %s is a link to a file that doesn't exist", ErrInvalidPath, rel)
	}
	if !within(root, real) {
		return "", fmt.Errorf("%w: %q leaves the workspace", ErrInvalidPath, rel)
	}
	return real, nil
}

// writeFile saves data crash-safely (a temporary file renamed over the old one) and keeps
// the file's permissions. A file with hard links is written in place instead, so the
// other names keep seeing the same file; so is one where the temporary file can't be made (a
// folder that can't be written to, a very long name). One that may not be written to is
// ErrReadOnly: the rename would replace it all the same.
func writeFile(path string, data []byte) error {
	perm := fs.FileMode(0o644)
	if info, err := os.Stat(path); err == nil {
		if info.IsDir() {
			return ErrIsDir
		}
		if !info.Mode().IsRegular() {
			return ErrNotAFile // writing in place (hard links) would wait on a pipe
		}
		if err := unix.Access(path, unix.W_OK); errors.Is(err, fs.ErrPermission) || errors.Is(err, unix.EROFS) {
			return ErrReadOnly
		}
		perm = info.Mode().Perm()
		if st, ok := info.Sys().(*syscall.Stat_t); ok && st.Nlink > 1 {
			return os.WriteFile(path, data, perm)
		}
		err := fsutil.WriteFile(path, data, perm)
		if errors.Is(err, fs.ErrPermission) || errors.Is(err, unix.ENAMETOOLONG) {
			return os.WriteFile(path, data, perm)
		}
		return err
	}
	return fsutil.WriteFile(path, data, perm)
}

// CreateFile creates a new empty file; the parent directory must exist.
func (f Files) CreateFile(rel string) (api.FileVersion, error) {
	abs, err := f.resolveFile(rel)
	if err != nil {
		return api.FileVersion{}, err
	}
	file, err := os.OpenFile(abs, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return api.FileVersion{}, mapFSError(err, rel)
	}
	if err := file.Close(); err != nil {
		return api.FileVersion{}, fmt.Errorf("close %s: %w", rel, err)
	}
	return api.FileVersion{Path: relOf(f.root, abs), Version: version(nil)}, nil
}

// CreateDir creates a new directory; the parent directory must exist.
func (f Files) CreateDir(rel string) error {
	abs, err := f.resolveFile(rel)
	if err != nil {
		return err
	}
	return mapFSError(os.Mkdir(abs, 0o755), rel)
}

// Rename moves an entry; the target must not exist (a case-only rename is allowed). A
// symlink is renamed itself, wherever it points.
func (f Files) Rename(from, to string) error {
	fromAbs, err := f.resolveEntry(from)
	if err != nil {
		return err
	}
	toAbs, err := f.resolveEntry(to)
	if err != nil {
		return err
	}
	fromInfo, err := os.Lstat(fromAbs)
	if err != nil {
		return mapFSError(err, from)
	}
	if toInfo, err := os.Lstat(toAbs); err == nil && !os.SameFile(fromInfo, toInfo) {
		return fmt.Errorf("%s: %w", to, ErrExists)
	}
	if fromInfo.IsDir() && within(fromAbs, toAbs) && fromAbs != toAbs {
		return fmt.Errorf("%w: cannot move a folder into itself", ErrInvalidPath)
	}
	return mapFSError(os.Rename(fromAbs, toAbs), from)
}

// Delete removes a file or a folder with everything in it. A symlink is removed itself
// (never what it points to).
func (f Files) Delete(rel string) error {
	abs, err := f.resolveEntry(rel)
	if err != nil {
		return err
	}
	if _, err := os.Lstat(abs); err != nil {
		return mapFSError(err, rel)
	}
	return mapFSError(os.RemoveAll(abs), rel)
}

// resolveFile resolves a path that must not be the root itself.
func (f Files) resolveFile(rel string) (string, error) {
	if isRoot(rel) {
		return "", fmt.Errorf("%w: the workspace root cannot be used here", ErrInvalidPath)
	}
	return Resolve(f.root, rel)
}

// resolveEntry resolves the folder an entry is in, but not the entry itself: a symlink
// stays the link (to rename or delete it), even when it points outside the folder.
func (f Files) resolveEntry(rel string) (string, error) {
	if isRoot(rel) {
		return "", fmt.Errorf("%w: the workspace root cannot be used here", ErrInvalidPath)
	}
	rel = strings.TrimSuffix(rel, "/")
	parent, name := path.Split(rel)
	if name == "." || name == ".." {
		return "", fmt.Errorf("%w: %q", ErrInvalidPath, rel)
	}
	dir, err := Resolve(f.root, strings.TrimSuffix(parent, "/"))
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, name), nil
}

// readLimited reads a regular file of at most MaxFileSize. It's opened without waiting
// (O_NONBLOCK: opening a named pipe would otherwise wait for a writer), and what was opened
// is checked: the path may have been replaced since it was looked at.
func readLimited(abs string) ([]byte, error) {
	file, err := os.OpenFile(abs, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	if info, err := file.Stat(); err != nil {
		return nil, err
	} else if !info.Mode().IsRegular() {
		return nil, ErrNotAFile
	}
	data, err := io.ReadAll(io.LimitReader(file, MaxFileSize+1))
	if err != nil {
		return nil, err
	}
	if len(data) > MaxFileSize {
		return nil, ErrTooLarge
	}
	return data, nil
}

// version is a content hash, so it changes exactly when the content changes.
func version(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:12])
}

func isDirEntry(dir string, e fs.DirEntry) bool {
	if e.IsDir() {
		return true
	}
	if e.Type()&fs.ModeSymlink != 0 {
		info, err := os.Stat(filepath.Join(dir, e.Name()))
		return err == nil && info.IsDir()
	}
	return false
}

func relOf(root, abs string) string {
	rel, _ := toRel(root, abs)
	return rel
}

func joinRel(dir, name string) string {
	if dir == "" {
		return name
	}
	return dir + "/" + name
}

func mapFSError(err error, rel string) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, ErrTooLarge):
		return fmt.Errorf("%s: %w", rel, ErrTooLarge)
	case errors.Is(err, ErrNotAFile):
		return fmt.Errorf("%s: %w", rel, ErrNotAFile)
	case errors.Is(err, ErrReadOnly):
		return fmt.Errorf("%s: %w", rel, ErrReadOnly)
	case errors.Is(err, fs.ErrNotExist):
		return fmt.Errorf("%s: %w", rel, ErrNotFound)
	case errors.Is(err, fs.ErrExist):
		return fmt.Errorf("%s: %w", rel, ErrExists)
	default:
		return fmt.Errorf("%s: %w", rel, err)
	}
}
