package workspace

import (
	"errors"
	"io/fs"
	"path/filepath"
	"slices"
	"time"

	"milli/internal/api"
)

const (
	// MaxListedFiles caps the file list for quick open; bigger folders are truncated.
	MaxListedFiles = 20000
	// listBudget caps the time one listing may take.
	listBudget = 3 * time.Second
)

// skippedInList are folders whose contents nobody opens by name in an editor: version
// control, dependencies, caches and virtual environments.
var skippedInList = map[string]bool{
	".git": true, ".hg": true, ".svn": true,
	"node_modules": true, "__pycache__": true, ".venv": true, "venv": true,
	".mypy_cache": true, ".pytest_cache": true, ".idea": true, ".vscode": true,
	CasesDir: true,
}

var errListFull = errors.New("list full")

// ListFiles lists every regular file in the folder (workspace-relative, "/"-separated,
// sorted), for quick open. Symlinks (to files or folders) are not listed or followed.
// Truncated when it hits MaxListedFiles or the time budget.
func (f Files) ListFiles() (api.FileList, error) {
	out := api.FileList{Files: []string{}}
	deadline := time.Now().Add(listBudget)
	seen := 0 // entries visited, files or not: a deep tree with few files must stop too
	err := filepath.WalkDir(f.root, func(p string, d fs.DirEntry, err error) error {
		if seen++; seen%256 == 0 && time.Now().After(deadline) {
			return errListFull
		}
		if err != nil {
			if d != nil && d.IsDir() && p != f.root {
				return fs.SkipDir // unreadable folder: skip it, keep going
			}
			return nil
		}
		if d.IsDir() {
			if p != f.root && skippedInList[d.Name()] {
				return fs.SkipDir
			}
			return nil
		}
		if !d.Type().IsRegular() {
			return nil
		}
		if len(out.Files) >= MaxListedFiles {
			return errListFull
		}
		rel, err := filepath.Rel(f.root, p)
		if err != nil {
			return nil
		}
		out.Files = append(out.Files, filepath.ToSlash(rel))
		return nil
	})
	if errors.Is(err, errListFull) {
		out.Truncated = true
	} else if err != nil {
		return api.FileList{}, mapFSError(err, "")
	}
	slices.Sort(out.Files)
	return out, nil
}
