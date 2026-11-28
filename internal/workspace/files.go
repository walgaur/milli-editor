package workspace

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode/utf8"

	"milli/internal/api"
)

// MaxFileSize is the largest file milli opens or saves.
const MaxFileSize = 5 << 20

// hiddenInTree are names never shown in the explorer.
var hiddenInTree = []string{".git"}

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
		if slices.Contains(hiddenInTree, e.Name()) {
			continue
		}
		typ := "file"
		if isDirEntry(abs, e) {
			typ = "dir"
		}
		out.Entries = append(out.Entries, api.TreeEntry{
			Name: e.Name(),
			Path: joinRel(out.Path, e.Name()),
			Type: typ,
		})
	}
	slices.SortFunc(out.Entries, func(a, b api.TreeEntry) int {
		if a.Type != b.Type {
			if a.Type == "dir" {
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
	if info.Size() > MaxFileSize {
		return api.FileContent{}, fmt.Errorf("%s is %d MB: %w", rel, info.Size()>>20, ErrTooLarge)
	}
	data, err := readLimited(abs)
	if err != nil {
		return api.FileContent{}, mapFSError(err, rel)
	}
	if isBinary(data) {
		return api.FileContent{}, fmt.Errorf("%s: %w", rel, ErrBinary)
	}
	return api.FileContent{Path: relOf(f.root, abs), Content: string(data), Version: version(data)}, nil
}

// Save writes content if the file on disk still matches baseVersion ("" skips the check).
func (f Files) Save(rel, content, baseVersion string) (api.FileVersion, error) {
	abs, err := f.resolveFile(rel)
	if err != nil {
		return api.FileVersion{}, err
	}
	if len(content) > MaxFileSize {
		return api.FileVersion{}, fmt.Errorf("%s: %w", rel, ErrTooLarge)
	}
	if baseVersion != "" {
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
	data := []byte(content)
	if err := os.WriteFile(abs, data, 0o644); err != nil {
		return api.FileVersion{}, mapFSError(err, rel)
	}
	return api.FileVersion{Path: relOf(f.root, abs), Version: version(data)}, nil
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

// Rename moves an entry; the target must not exist (a case-only rename is allowed).
func (f Files) Rename(from, to string) error {
	fromAbs, err := f.resolveFile(from)
	if err != nil {
		return err
	}
	toAbs, err := f.resolveFile(to)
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

// Delete removes a file or a directory tree.
func (f Files) Delete(rel string) error {
	abs, err := f.resolveFile(rel)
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

func readLimited(abs string) ([]byte, error) {
	file, err := os.Open(abs)
	if err != nil {
		return nil, err
	}
	defer file.Close()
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

// isBinary treats NUL bytes or invalid UTF-8 as binary (editing would corrupt them).
func isBinary(data []byte) bool {
	head := data[:min(len(data), 8000)]
	return bytes.IndexByte(head, 0) >= 0 || !utf8.Valid(data)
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
	case errors.Is(err, fs.ErrNotExist):
		return fmt.Errorf("%s: %w", rel, ErrNotFound)
	case errors.Is(err, fs.ErrExist):
		return fmt.Errorf("%s: %w", rel, ErrExists)
	default:
		return fmt.Errorf("%s: %w", rel, err)
	}
}
