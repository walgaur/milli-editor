package workspace

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"milli/internal/api"
)

// Browse lists the subdirectories of an absolute path for the Open Folder dialog.
// It is read-only and returns directories only; hidden (dot) directories are skipped.
// An empty path starts at the user's home directory.
// TODO(spec): on Windows, list drive letters when going up from a drive root.
func Browse(path string) (api.BrowseResult, error) {
	if path == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return api.BrowseResult{}, fmt.Errorf("locate home dir: %w", err)
		}
		path = home
	}
	if !filepath.IsAbs(path) {
		return api.BrowseResult{}, fmt.Errorf("%w: %q is not absolute", ErrInvalidPath, path)
	}
	path = filepath.Clean(path)
	entries, err := os.ReadDir(path)
	if err != nil {
		return api.BrowseResult{}, mapFSError(err, path)
	}
	out := api.BrowseResult{Path: path, Entries: []api.BrowseEntry{}}
	if parent := filepath.Dir(path); parent != path {
		out.Parent = parent
	}
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".") || !isDirEntry(path, e) {
			continue
		}
		out.Entries = append(out.Entries, api.BrowseEntry{Name: e.Name(), Path: filepath.Join(path, e.Name())})
	}
	slices.SortFunc(out.Entries, func(a, b api.BrowseEntry) int {
		return strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name))
	})
	return out, nil
}

// MakeFolder creates a folder named name inside the absolute folder parent (for the
// folder picker's New Folder) and returns its path.
func MakeFolder(parent, name string) (string, error) {
	if !filepath.IsAbs(parent) {
		return "", fmt.Errorf("%w: %q is not absolute", ErrInvalidPath, parent)
	}
	if err := validName(name); err != nil {
		return "", err
	}
	path := filepath.Join(filepath.Clean(parent), name)
	if err := os.Mkdir(path, 0o755); err != nil {
		return "", mapFSError(err, path)
	}
	return path, nil
}

// validName accepts a single file or folder name.
func validName(name string) error {
	if name == "" || name == "." || name == ".." || strings.ContainsAny(name, `/\`) || strings.ContainsRune(name, 0) {
		return fmt.Errorf("%w: %q is not a valid folder name", ErrInvalidPath, name)
	}
	return nil
}
