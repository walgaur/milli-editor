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
