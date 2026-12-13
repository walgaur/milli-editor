package testcases

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"milli/internal/api"
	"milli/internal/fsutil"
)

// FolderDir is the folder Milli keeps its files in, inside an open folder.
const FolderDir = ".milli"

// testsDir holds the test case files, at the same paths as their source files.
var testsDir = filepath.Join(FolderDir, "tests")

// Folder keeps the test cases of the files in an open folder in the folder itself:
// src/a.cpp's are in .milli/tests/src/a.cpp.toml (see toml.go). Cases an earlier version
// kept in Milli's data folder move in the first time they're read; when a file has cases
// in both places, the folder's win. Get it with Store.InFolder.
type Folder struct {
	root string // absolute, symlinks resolved
	data *Store
}

// InFolder returns the store for the files in the open folder root.
func (s *Store) InFolder(root string) *Folder { return &Folder{root: root, data: s} }

// file is where the cases of the source file abs are kept ("" if abs isn't a file of the
// folder that can have cases).
func (f *Folder) file(abs string) string {
	rel, ok := f.rel(abs)
	if !ok {
		return ""
	}
	return filepath.Join(f.root, testsDir, rel+".toml")
}

// dir is the folder holding the case files of the files under the folder abs.
func (f *Folder) dir(abs string) string {
	rel, ok := f.rel(abs)
	if !ok {
		return ""
	}
	return filepath.Join(f.root, testsDir, rel)
}

// rel is abs relative to the root; not ok for the root itself, paths outside it, and
// Milli's own folder.
func (f *Folder) rel(abs string) (string, bool) {
	rel, err := filepath.Rel(f.root, abs)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", false
	}
	if rel == FolderDir || strings.HasPrefix(rel, FolderDir+string(filepath.Separator)) {
		return "", false
	}
	return rel, true
}

// shown is a path as the page shows it: relative to the folder, "/"-separated.
func (f *Folder) shown(path string) string {
	rel, err := filepath.Rel(f.root, path)
	if err != nil {
		return path
	}
	return filepath.ToSlash(rel)
}

// Get returns the cases of the source file abs, their version and where they're kept. An
// unreadable file is an *UnreadableError.
func (f *Folder) Get(abs string) (api.TestCases, error) {
	f.data.folderMu.Lock()
	defer f.data.folderMu.Unlock()
	path := f.file(abs)
	if path == "" {
		return api.TestCases{Cases: []api.TestCase{}}, nil
	}
	out := api.TestCases{File: f.shown(path)}
	cases, exists, err := f.read(path)
	if err != nil {
		return out, err
	}
	if exists {
		f.data.drop(abs) // the folder's cases win over a copy left in the data folder
	} else if cases = f.data.get(abs); !blank(cases) {
		// Saved in the data folder by an earlier version: they move in now (or stay
		// there, and are still shown, if the folder can't be written).
		if f.write(path, cases) == nil {
			f.data.drop(abs)
		}
	}
	out.Cases, out.Version = cases, Version(cases)
	return out, nil
}

// Put replaces the cases of the source file abs, if what's saved is still at version base
// (else ErrChanged), and returns their new version. Blank cases remove the file (and the
// folders it leaves empty, .milli included).
func (f *Folder) Put(abs string, cases []api.TestCase, base string) (string, error) {
	if err := Validate(cases); err != nil {
		return "", err
	}
	f.data.folderMu.Lock()
	defer f.data.folderMu.Unlock()
	path := f.file(abs)
	if path == "" {
		return "", ErrUnreadable // not a file that can have cases (the workspace checks first)
	}
	now, exists, err := f.read(path)
	if err != nil {
		return "", err // never written over: it's fixed (or deleted) by hand
	}
	if !exists {
		now = f.data.get(abs)
	}
	v := Version(cases)
	if Version(now) != base && Version(now) != v {
		return "", ErrChanged
	}
	if blank(cases) {
		err = f.remove(path)
	} else {
		err = f.write(path, cases)
	}
	if err != nil {
		return "", err
	}
	f.data.drop(abs)
	return v, nil
}

// Move moves the cases of a renamed or moved file, or of every file under a renamed or
// moved folder (to is where it is now). Cases already saved for a new path are kept, the
// moved ones added after them. Best effort: what can't be moved is left behind.
func (f *Folder) Move(from, to string) {
	f.data.folderMu.Lock()
	defer f.data.folderMu.Unlock()
	f.data.Move(from, to)
	f.transfer(from, to, true)
}

// Copy gives a duplicated file (or every file under a duplicated folder) the cases of its
// original. Best effort.
func (f *Folder) Copy(from, to string) {
	f.data.folderMu.Lock()
	defer f.data.folderMu.Unlock()
	f.data.Copy(from, to)
	f.transfer(from, to, false)
}

// Delete removes the cases of a deleted file, or of every file under a deleted folder.
func (f *Folder) Delete(abs string) {
	f.data.folderMu.Lock()
	defer f.data.folderMu.Unlock()
	f.data.Delete(abs)
	if path := f.file(abs); path != "" {
		_ = f.remove(path)
	}
	if dir := f.dir(abs); dir != "" {
		_ = os.RemoveAll(dir)
		f.prune(filepath.Dir(dir))
	}
}

// Orphans lists the saved cases whose file is gone (renamed, moved or deleted outside
// Milli), by the absolute path the file had.
func (f *Folder) Orphans() []api.OrphanFile {
	f.data.folderMu.Lock()
	defer f.data.folderMu.Unlock()
	var out []api.OrphanFile
	listed := map[string]bool{}
	top := filepath.Join(f.root, testsDir)
	_ = filepath.WalkDir(top, func(path string, d fs.DirEntry, err error) error {
		if err != nil || !d.Type().IsRegular() || !strings.HasSuffix(path, ".toml") {
			return nil
		}
		src := filepath.Join(f.root, strings.TrimSuffix(strings.TrimPrefix(path, top), ".toml"))
		if isFile(src) {
			return nil
		}
		o := api.OrphanFile{Path: src}
		var bad *UnreadableError
		if cases, _, err := f.read(path); errors.As(err, &bad) {
			o.Unreadable = bad.Reason
		} else if blank(cases) {
			return nil
		} else {
			o.Cases = len(cases)
		}
		listed[src] = true
		out = append(out, o)
		return nil
	})
	for _, o := range f.data.orphans(f.root) {
		if !listed[o.Path] {
			out = append(out, o)
		}
	}
	return out
}

// Attach adds the cases saved for from (a file that's gone) to those of the file to, and
// removes them from from.
func (f *Folder) Attach(from, to string) error {
	f.data.folderMu.Lock()
	defer f.data.folderMu.Unlock()
	src, dst := f.file(from), f.file(to)
	if src == "" || dst == "" {
		return ErrUnreadable
	}
	if src == dst {
		return nil // already there
	}
	add, exists, err := f.read(src)
	if err != nil {
		return err
	}
	if !exists {
		add = f.data.get(from)
	}
	have, exists, err := f.read(dst)
	if err != nil {
		return err
	}
	if !exists {
		have = f.data.get(to)
	}
	merged, err := merge(have, add)
	if err != nil {
		return err
	}
	if err := f.write(dst, merged); err != nil {
		return err
	}
	f.data.drop(to)
	f.data.drop(from)
	return f.remove(src)
}

// transfer moves (or copies) the case files of from to to: one file, or every one under
// a folder.
func (f *Folder) transfer(from, to string, move bool) {
	src, dst := f.file(from), f.file(to)
	if src == "" || dst == "" {
		return
	}
	if info, err := os.Stat(to); err != nil || !info.IsDir() {
		f.transferFile(src, dst, move)
		return
	}
	srcDir, dstDir := f.dir(from), f.dir(to)
	var files []string
	_ = filepath.WalkDir(srcDir, func(path string, d fs.DirEntry, err error) error {
		if err == nil && d.Type().IsRegular() && strings.HasSuffix(path, ".toml") {
			files = append(files, path)
		}
		return nil
	})
	for _, path := range files {
		f.transferFile(path, filepath.Join(dstDir, strings.TrimPrefix(path, srcDir)), move)
	}
}

// transferFile moves (or copies) one case file. Into an existing one, the cases are
// added after its own; when they don't fit, or either can't be read, nothing changes.
func (f *Folder) transferFile(src, dst string, move bool) {
	add, exists, err := f.read(src)
	if err != nil || !exists {
		return
	}
	if _, there, _ := f.read(dst); !there && move {
		if os.MkdirAll(filepath.Dir(dst), 0o755) == nil && os.Rename(src, dst) == nil {
			f.prune(filepath.Dir(src))
		}
		return
	}
	have, _, err := f.read(dst)
	if err != nil {
		return
	}
	merged, err := merge(have, add)
	if err != nil || f.write(dst, merged) != nil {
		return
	}
	if move {
		_ = f.remove(src)
	}
}

// maxFileBytes caps a case file read: twice what the most cases Milli keeps take, which
// leaves room for escapes. A bigger one (in a cloned repo) isn't read into memory.
const maxFileBytes = 2 * api.MaxTestCases * api.MaxTestCaseBytes

var errFileTooLarge = fmt.Errorf("it's over %d MB", maxFileBytes>>20)

// read reads a case file: exists is false when there's none. A file that can't be read
// is an *UnreadableError.
func (f *Folder) read(path string) (cases []api.TestCase, exists bool, err error) {
	var data []byte
	info, err := os.Stat(path)
	if errors.Is(err, fs.ErrNotExist) {
		return []api.TestCase{}, false, nil
	}
	if err == nil && info.Size() > maxFileBytes {
		err = errFileTooLarge
	}
	if err == nil {
		data, err = os.ReadFile(path)
	}
	if err == nil {
		cases, err = decodeTOML(data)
	}
	if err != nil {
		var pe *fs.PathError
		if errors.As(err, &pe) {
			err = pe.Err
		}
		return nil, true, &UnreadableError{File: f.shown(path), Reason: err.Error()}
	}
	return cases, true, nil
}

// write saves a case file (atomically: a temporary file, then renamed).
func (f *Folder) write(path string, cases []api.TestCase) error {
	if blank(cases) {
		return f.remove(path)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return fsutil.WriteFile(path, encodeTOML(cases), 0o644)
}

// remove deletes a case file and the folders it leaves empty.
func (f *Folder) remove(path string) error {
	if err := os.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	f.prune(filepath.Dir(path))
	return nil
}

// prune removes dir and its parents while they're empty, up to .milli (included).
func (f *Folder) prune(dir string) {
	top := filepath.Join(f.root, FolderDir)
	for (dir == top || strings.HasPrefix(dir, top+string(filepath.Separator))) && os.Remove(dir) == nil && dir != top {
		dir = filepath.Dir(dir)
	}
}
