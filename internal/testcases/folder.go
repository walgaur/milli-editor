package testcases

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"

	"milli/internal/api"
	"milli/internal/fsutil"
)

// FolderDir is the folder Milli keeps its files in, inside an open folder.
const FolderDir = ".milli"

// testsDir, inside FolderDir, holds the test case files, at the same paths as their
// source files.
const testsDir = "tests"

// Folder keeps the test cases of the files in an open folder in the folder itself:
// src/a.cpp's are in .milli/tests/src/a.cpp.toml (see toml.go). Cases an earlier version
// kept in Milli's data folder move in the first time they're read; when a file has cases
// in both places, the folder's win. Get it with Store.InFolder.
//
// Every read, write, rename and delete goes through an os.Root opened on .milli (open):
// no path leads out of it, symlinks included, so a cloned repo's links can't make Milli
// write or delete anywhere else. .milli itself must be a real folder, not a link.
type Folder struct {
	root string // absolute, symlinks resolved
	data *Store
}

// InFolder returns the store for the files in the open folder root.
func (s *Store) InFolder(root string) *Folder { return &Folder{root: root, data: s} }

// errNotAFolder: .milli is something other than a real folder (a link, say).
var errNotAFolder = errors.New("it isn't a folder (Milli doesn't follow a link there)")

// open opens the folder's .milli, making it when create is true and it isn't there. With
// no .milli (and create false) the error is fs.ErrNotExist.
func (f *Folder) open(create bool) (*os.Root, error) { return OpenDir(f.root, create) }

// OpenDir opens the .milli of the open folder (absolute, symlinks resolved), making it
// when create is true and it isn't there. With no .milli (and create false) the error is
// fs.ErrNotExist. .milli must be a real folder, not a link: what's read and written
// through the os.Root returned stays inside it.
func OpenDir(folder string, create bool) (*os.Root, error) {
	top := filepath.Join(folder, FolderDir)
	info, err := os.Lstat(top)
	if errors.Is(err, fs.ErrNotExist) && create {
		if err := os.Mkdir(top, 0o755); err != nil && !errors.Is(err, fs.ErrExist) {
			return nil, err
		}
		info, err = os.Lstat(top)
	}
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, &UnreadableError{File: FolderDir, Reason: errNotAFolder.Error()}
	}
	root, err := os.OpenRoot(top)
	if err != nil {
		return nil, err
	}
	// The folder opened is the one just checked (not a link put there since).
	if opened, err := root.Stat("."); err != nil || !os.SameFile(info, opened) {
		root.Close()
		return nil, &UnreadableError{File: FolderDir, Reason: errNotAFolder.Error()}
	}
	return root, nil
}

// file is where the cases of the source file abs are kept, relative to .milli ("" if abs
// isn't a file of the folder that can have cases).
func (f *Folder) file(abs string) string {
	rel, ok := f.rel(abs)
	if !ok {
		return ""
	}
	return filepath.Join(testsDir, rel+".toml")
}

// dir is the folder holding the case files of the files under the folder abs, relative to
// .milli.
func (f *Folder) dir(abs string) string {
	rel, ok := f.rel(abs)
	if !ok {
		return ""
	}
	return filepath.Join(testsDir, rel)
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

// shown is a case file's name (relative to .milli) as the page shows it: relative to the
// folder, "/"-separated.
func (f *Folder) shown(name string) string {
	return filepath.ToSlash(filepath.Join(FolderDir, name))
}

// Get returns the cases of the source file abs, their version and where they're kept. An
// unreadable file is an *UnreadableError.
func (f *Folder) Get(abs string) (api.TestCases, error) {
	f.data.folderMu.Lock()
	defer f.data.folderMu.Unlock()
	name := f.file(abs)
	if name == "" {
		return api.TestCases{Cases: []api.TestCase{}}, nil
	}
	out := api.TestCases{File: f.shown(name)}
	root, err := f.open(false)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return out, unreadable(err)
	}
	cases, exists, err := f.read(root, name)
	if err != nil {
		return out, err
	}
	if exists {
		f.data.drop(abs) // the folder's cases win over a copy left in the data folder
	} else if cases = f.data.get(abs); !blank(cases) {
		// Saved in the data folder by an earlier version: they move in now (or stay
		// there, and are still shown, if the folder can't be written).
		if f.writeNew(&root, name, cases) == nil {
			f.data.drop(abs)
		}
	}
	if root != nil {
		root.Close()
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
	name := f.file(abs)
	if name == "" {
		return "", ErrUnreadable // not a file that can have cases (the workspace checks first)
	}
	root, err := f.open(!blank(cases))
	if errors.Is(err, fs.ErrNotExist) {
		root, err = nil, nil // no .milli, and nothing to save
	}
	if err != nil {
		return "", unreadable(err)
	}
	if root != nil {
		defer root.Close()
	}
	now, exists, err := f.read(root, name)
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
	if root != nil {
		if err := f.write(root, name, cases); err != nil {
			return "", err
		}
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
	root, err := f.open(false)
	if err != nil {
		return
	}
	defer root.Close()
	if name := f.file(abs); name != "" {
		_ = f.remove(root, name)
	}
	if dir := f.dir(abs); dir != "" {
		_ = root.RemoveAll(dir)
		f.prune(root, filepath.Dir(dir))
	}
}

// Orphans lists the saved cases whose file is gone (renamed, moved or deleted outside
// Milli), by the absolute path the file had.
func (f *Folder) Orphans() []api.OrphanFile {
	f.data.folderMu.Lock()
	defer f.data.folderMu.Unlock()
	var out []api.OrphanFile
	listed := map[string]bool{}
	if root, err := f.open(false); err == nil {
		_ = fs.WalkDir(root.FS(), testsDir, func(p string, d fs.DirEntry, err error) error {
			if err != nil || !d.Type().IsRegular() || !strings.HasSuffix(p, ".toml") {
				return nil
			}
			rel := strings.TrimSuffix(strings.TrimPrefix(p, testsDir+"/"), ".toml")
			src := filepath.Join(f.root, filepath.FromSlash(rel))
			if isFile(src) {
				return nil
			}
			o := api.OrphanFile{Path: src}
			var bad *UnreadableError
			if cases, _, err := f.read(root, filepath.FromSlash(p)); errors.As(err, &bad) {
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
		root.Close()
	}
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
	root, err := f.open(true)
	if err != nil {
		return unreadable(err)
	}
	defer root.Close()
	add, exists, err := f.read(root, src)
	if err != nil {
		return err
	}
	if !exists {
		add = f.data.get(from)
	}
	have, exists, err := f.read(root, dst)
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
	if err := f.write(root, dst, merged); err != nil {
		return err
	}
	f.data.drop(to)
	f.data.drop(from)
	return f.remove(root, src)
}

// transfer moves (or copies) the case files of from to to: one file, or every one under
// a folder.
func (f *Folder) transfer(from, to string, move bool) {
	src, dst := f.file(from), f.file(to)
	if src == "" || dst == "" {
		return
	}
	root, err := f.open(false)
	if err != nil {
		return // no .milli: nothing to move
	}
	defer root.Close()
	if info, err := os.Stat(to); err != nil || !info.IsDir() {
		f.transferFile(root, src, dst, move)
		return
	}
	srcDir, dstDir := filepath.ToSlash(f.dir(from)), filepath.ToSlash(f.dir(to))
	var files []string
	_ = fs.WalkDir(root.FS(), srcDir, func(p string, d fs.DirEntry, err error) error {
		if err == nil && d.Type().IsRegular() && strings.HasSuffix(p, ".toml") {
			files = append(files, p)
		}
		return nil
	})
	for _, p := range files {
		f.transferFile(root, filepath.FromSlash(p), filepath.FromSlash(path.Join(dstDir, strings.TrimPrefix(p, srcDir))), move)
	}
}

// transferFile moves (or copies) one case file. Into an existing one, the cases are
// added after its own; when they don't fit, or either can't be read, nothing changes.
func (f *Folder) transferFile(root *os.Root, src, dst string, move bool) {
	add, exists, err := f.read(root, src)
	if err != nil || !exists {
		return
	}
	_, there, _ := f.read(root, dst)
	if there && sameFile(root, src, dst) {
		if move { // on a disk that ignores case, a.toml is A.toml: only its name changes
			_ = root.Rename(src, dst)
		}
		return
	}
	if !there && move {
		if root.MkdirAll(filepath.Dir(dst), 0o755) == nil && root.Rename(src, dst) == nil {
			f.prune(root, filepath.Dir(src))
		}
		return
	}
	have, _, err := f.read(root, dst)
	if err != nil {
		return
	}
	merged, err := merge(have, add)
	if err != nil || f.write(root, dst, merged) != nil {
		return
	}
	if move {
		_ = f.remove(root, src)
	}
}

func sameFile(root *os.Root, a, b string) bool {
	ai, errA := root.Stat(a)
	bi, errB := root.Stat(b)
	return errA == nil && errB == nil && os.SameFile(ai, bi)
}

// maxFileBytes caps a case file read: room for cases larger than Milli keeps (written by
// hand, or before the limit). A bigger one (in a cloned repo) isn't read into memory.
const maxFileBytes = 16 << 20

var errFileTooLarge = fmt.Errorf("it's over %d MB", maxFileBytes>>20)

// errNotAFile: a case file that's something other than a file (a named pipe, a folder).
var errNotAFile = errors.New("it isn't a file")

// read reads a case file (name relative to .milli; root nil: there's no .milli): exists is
// false when there's none. A file that can't be read is an *UnreadableError. Only regular
// files are opened: a named pipe would block.
func (f *Folder) read(root *os.Root, name string) (cases []api.TestCase, exists bool, err error) {
	if root == nil {
		return []api.TestCase{}, false, nil
	}
	var data []byte
	info, err := root.Stat(name)
	if errors.Is(err, fs.ErrNotExist) {
		return []api.TestCase{}, false, nil
	}
	switch {
	case err != nil:
	case !info.Mode().IsRegular():
		err = errNotAFile
	case info.Size() > maxFileBytes:
		err = errFileTooLarge
	default:
		data, err = root.ReadFile(name)
	}
	if err == nil {
		cases, err = decodeTOML(data)
	}
	if err != nil {
		var pe *fs.PathError
		if errors.As(err, &pe) {
			err = pe.Err
		}
		return nil, true, &UnreadableError{File: f.shown(name), Reason: err.Error()}
	}
	return cases, true, nil
}

// write saves a case file (atomically: a temporary file, then renamed).
func (f *Folder) write(root *os.Root, name string, cases []api.TestCase) error {
	if blank(cases) {
		return f.remove(root, name)
	}
	if err := root.MkdirAll(filepath.Dir(name), 0o755); err != nil {
		return err
	}
	return fsutil.WriteFileIn(root, name, encodeTOML(cases), 0o644)
}

// writeNew is write when .milli may not be there yet: it's made (and *root opened).
func (f *Folder) writeNew(root **os.Root, name string, cases []api.TestCase) error {
	if *root == nil {
		r, err := f.open(true)
		if err != nil {
			return err
		}
		*root = r
	}
	return f.write(*root, name, cases)
}

// remove deletes a case file and the folders it leaves empty.
func (f *Folder) remove(root *os.Root, name string) error {
	if err := root.Remove(name); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	f.prune(root, filepath.Dir(name))
	return nil
}

// prune removes dir (relative to .milli) and its parents while they're empty, then .milli
// itself when it's left empty.
func (f *Folder) prune(root *os.Root, dir string) {
	for dir != "." && dir != "" {
		if root.Remove(dir) != nil {
			return
		}
		dir = filepath.Dir(dir)
	}
	// .milli itself: os.Remove deletes only an empty folder (or a link, never what it
	// points to).
	_ = os.Remove(filepath.Join(f.root, FolderDir))
}

// unreadable is err as an *UnreadableError for .milli (when it isn't one already).
func unreadable(err error) error {
	if _, ok := errors.AsType[*UnreadableError](err); ok {
		return err
	}
	return &UnreadableError{File: FolderDir, Reason: err.Error()}
}
