package workspace

import (
	"errors"
	"fmt"
	"io/fs"
	"milli/internal/fsutil"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// ErrNotTemporary: moving files out is only possible while using temporary files.
var ErrNotTemporary = errors.New("not using temporary files")

// MoveConflictError lists files that already exist in the destination folder.
type MoveConflictError struct {
	Folder string
	Paths  []string // relative, "/"-separated
}

func (e *MoveConflictError) Error() string {
	return fmt.Sprintf("%d file(s) already exist in %s: %s", len(e.Paths), e.Folder, strings.Join(e.Paths, ", "))
}

func (e *MoveConflictError) Unwrap() error { return ErrExists }

// moveItem is one file or directory of the temporary folder.
type moveItem struct {
	rel  string // "/"-separated
	src  string
	dst  string
	dir  bool
	mode fs.FileMode
}

// planMove lists the temporary folder's contents and the files that would be replaced.
// A folder that exists in both places is merged; a file and a folder with the same name
// can't be, and is an error even with overwrite.
func planMove(srcRoot, dstRoot string) (items []moveItem, conflicts []string, err error) {
	err = filepath.WalkDir(srcRoot, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if path == srcRoot {
			return nil
		}
		rel, _ := filepath.Rel(srcRoot, path)
		info, err := d.Info()
		if err != nil {
			return err
		}
		if !d.IsDir() && !info.Mode().IsRegular() {
			return nil // symlinks and special files aren't made by Milli: left in place
		}
		item := moveItem{rel: filepath.ToSlash(rel), src: path, dst: filepath.Join(dstRoot, rel), dir: d.IsDir(), mode: info.Mode().Perm()}
		if existing, err := os.Lstat(item.dst); err == nil {
			switch {
			case existing.IsDir() != item.dir:
				return fmt.Errorf("%s: a %s with this name exists in the folder: %w", item.rel, kind(existing.IsDir()), ErrExists)
			case !item.dir:
				conflicts = append(conflicts, item.rel)
			}
		} else if !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		items = append(items, item)
		return nil
	})
	sort.Strings(conflicts)
	return items, conflicts, err
}

func kind(dir bool) string {
	if dir {
		return "folder"
	}
	return "file"
}

// moveFiles copies every item into place (folders first, as listed), then removes what
// it moved: the files, then the folders that are left empty. Copying (not renaming) works
// across file systems (/tmp is often tmpfs). Files saved into the temporary folder
// meanwhile, and anything that wasn't moved, stay.
func moveFiles(items []moveItem) error {
	for _, it := range items {
		if it.dir {
			if err := os.MkdirAll(it.dst, 0o755); err != nil {
				return err
			}
			continue
		}
		// Files made in the temporary folder are private; in the user's folder they get
		// the usual permissions.
		if err := fsutil.CopyFile(it.src, it.dst, it.mode|0o644); err != nil {
			return fmt.Errorf("%s: %w", it.rel, err)
		}
	}
	for _, it := range items {
		if !it.dir {
			if err := os.Remove(it.src); err != nil && !errors.Is(err, fs.ErrNotExist) {
				return err
			}
		}
	}
	for i := len(items) - 1; i >= 0; i-- { // deepest folders first
		if items[i].dir {
			_ = os.Remove(items[i].src) // fails, and stays, if not empty
		}
	}
	return nil
}
