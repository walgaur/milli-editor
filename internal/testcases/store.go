// Package testcases keeps each source file's test cases. A file in an open folder keeps
// them in that folder, in .milli/tests/<file>.toml (Folder, folder.go), so they go into
// git with the code. The temporary files keep theirs in Milli's data folder
// (~/.local/share/milli/cases, or $XDG_DATA_HOME/milli/cases; Store, this file): one JSON
// file per source file, named by a hash of its absolute path. An unreadable entry there
// means "no cases" (it's Milli's own file); an unreadable file in a folder is reported and
// never overwritten.
//
// Cases saved in the data folder by earlier versions, for files in a folder, move into
// the folder the first time they're read.
package testcases

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"milli/internal/api"
	"milli/internal/fsutil"
)

// file is the on-disk format of one source file's cases.
type file struct {
	Path    string         `json:"path"` // absolute path of the source file
	Cases   []api.TestCase `json:"cases"`
	Updated time.Time      `json:"updated"`
}

// Store keeps test cases in Milli's data folder. It is safe for concurrent use.
type Store struct {
	dir string

	// folderMu serialises the Folder stores' writes (they have no state of their own).
	// It is taken before mu, never after.
	folderMu sync.Mutex
	mu       sync.Mutex
	// index maps each source file with cases to its entry's file name. It is built on
	// first use, so renaming a folder reads only the entries under it, not every one.
	index map[string]string
}

// DefaultDir is $XDG_DATA_HOME/milli/cases, by default ~/.local/share/milli/cases.
func DefaultDir() (string, error) {
	base := os.Getenv("XDG_DATA_HOME")
	if !filepath.IsAbs(base) { // unset or relative: the XDG default
		home, err := os.UserHomeDir()
		if err != nil {
			return "", fmt.Errorf("find the data folder: %w", err)
		}
		base = filepath.Join(home, ".local", "share")
	}
	return filepath.Join(base, "milli", "cases"), nil
}

// OldDir is where milli kept cases before they moved to DefaultDir: the cache folder,
// which cleaners may empty at any time.
func OldDir() (string, error) {
	base, err := os.UserCacheDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(base, "milli", "cases"), nil
}

// MoveOld moves the cases in old into dir (each file whose name isn't in dir yet; a file
// already in dir wins), then removes old and, when empty, its parent milli folder. It
// returns how many files were moved. Nothing to move is not an error.
func MoveOld(old, dir string) (int, error) {
	entries, err := os.ReadDir(old)
	if errors.Is(err, os.ErrNotExist) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return 0, fmt.Errorf("create %s: %w", dir, err)
	}
	moved := 0
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		from, to := filepath.Join(old, e.Name()), filepath.Join(dir, e.Name())
		if _, err := os.Lstat(to); err == nil {
			continue // already there: keep the newer location's copy
		}
		if err := moveFile(from, to); err != nil {
			return moved, fmt.Errorf("move %s: %w", e.Name(), err)
		}
		moved++
	}
	if err := os.RemoveAll(old); err != nil {
		return moved, err
	}
	_ = os.Remove(filepath.Dir(old)) // ~/.cache/milli, only if nothing else is in it
	return moved, nil
}

// moveFile renames, or copies and deletes when the folders are on different filesystems.
func moveFile(from, to string) error {
	if err := os.Rename(from, to); err == nil {
		return nil
	}
	if err := fsutil.CopyFile(from, to, 0o600); err != nil {
		return err
	}
	return os.Remove(from)
}

// NewStore keeps cases under dir (created on first write).
func NewStore(dir string) *Store { return &Store{dir: dir} }

// OpenDefault opens the store in DefaultDir. Cases Milli 0.0.1 kept in the cache folder
// are moved there first (once; nothing to do afterwards).
func OpenDefault(log *slog.Logger) (*Store, error) {
	dir, err := DefaultDir()
	if err != nil {
		return nil, err
	}
	if old, err := OldDir(); err == nil {
		if n, err := MoveOld(old, dir); err != nil {
			log.Warn("couldn't move test cases from the old folder", "from", old, "err", err)
		} else if n > 0 {
			log.Info("moved test cases to the data folder", "count", n, "to", dir)
		}
	}
	return NewStore(dir), nil
}

func (s *Store) name(abs string) string {
	sum := sha256.Sum256([]byte(abs))
	return filepath.Join(s.dir, hex.EncodeToString(sum[:16])+".json")
}

// Get returns the cases of a source file (none when there are none or its entry is
// unreadable) and their Version.
func (s *Store) Get(abs string) (api.TestCases, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cases := s.get(abs)
	return api.TestCases{Cases: cases, Version: Version(cases)}, nil
}

// Put replaces a source file's cases, if what's saved is still at version base (else
// ErrChanged), and returns their new version. Blank cases remove its entry.
func (s *Store) Put(abs string, cases []api.TestCase, base string) (string, error) {
	if err := Validate(cases); err != nil {
		return "", err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	v := Version(cases)
	if now := Version(s.get(abs)); now != base && now != v {
		return "", ErrChanged
	}
	return v, s.put(abs, cases)
}

// Move re-keys the cases of a renamed or moved file, or of every file under a renamed
// or moved folder. Cases already saved for the new path are kept, the moved ones added
// after them. Best effort: entries that can't be moved are left behind.
func (s *Store) Move(from, to string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.each(from, func(name string, f file) {
		dst := to + strings.TrimPrefix(f.Path, from)
		if s.add(dst, f.Cases) == nil && s.name(dst) != name {
			_ = s.remove(f.Path, name)
		}
	})
}

// Copy gives a duplicated file (or every file under a duplicated folder) the cases of its
// original. Best effort.
func (s *Store) Copy(from, to string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.each(from, func(_ string, f file) {
		_ = s.add(to+strings.TrimPrefix(f.Path, from), f.Cases)
	})
}

// Delete removes the cases of a file, or of every file under a folder.
func (s *Store) Delete(abs string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.each(abs, func(name string, f file) { _ = s.remove(f.Path, name) })
}

// DeleteWhere removes the cases of every source file whose absolute path is one that gone
// reports true for.
func (s *Store) DeleteWhere(gone func(path string) bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.loadIndex()
	for path, name := range s.index {
		if gone(path) {
			_ = s.remove(path, name)
		}
	}
}

// orphans lists the saved cases under root whose file is gone (absolute paths).
func (s *Store) orphans(root string) []api.OrphanFile {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []api.OrphanFile
	s.each(root, func(_ string, f file) {
		if !isFile(f.Path) && !blank(f.Cases) {
			out = append(out, api.OrphanFile{Path: f.Path, Cases: len(f.Cases)})
		}
	})
	return out
}

// drop removes a file's cases (only the file's, not those of files under it).
func (s *Store) drop(abs string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !blank(s.get(abs)) {
		_ = s.remove(abs, s.name(abs))
	}
}

func (s *Store) get(abs string) []api.TestCase {
	f, ok := s.read(s.name(abs))
	if !ok || f.Path != abs {
		return []api.TestCase{}
	}
	return f.Cases
}

func (s *Store) put(abs string, cases []api.TestCase) error {
	if blank(cases) {
		return s.remove(abs, s.name(abs))
	}
	return s.write(file{Path: abs, Cases: cases, Updated: time.Now().UTC()})
}

// add adds cases after those already saved for abs (see merge).
func (s *Store) add(abs string, cases []api.TestCase) error {
	merged, err := merge(s.get(abs), cases)
	if err != nil {
		return err
	}
	return s.put(abs, merged)
}

// isFile reports whether path is a file (not missing, not a folder).
func isFile(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

// each calls fn for every entry whose source path is abs or lies under it.
func (s *Store) each(abs string, fn func(name string, f file)) {
	s.loadIndex()
	prefix := abs + string(filepath.Separator)
	var matches []string
	for path, name := range s.index {
		if path == abs || strings.HasPrefix(path, prefix) {
			matches = append(matches, name)
		}
	}
	for _, name := range matches {
		if f, ok := s.read(name); ok {
			fn(name, f)
		}
	}
}

// loadIndex reads every entry once, to learn which source file each belongs to.
func (s *Store) loadIndex() {
	if s.index != nil {
		return
	}
	s.index = map[string]string{}
	entries, _ := os.ReadDir(s.dir)
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		name := filepath.Join(s.dir, e.Name())
		if f, ok := s.read(name); ok {
			s.index[f.Path] = name
		}
	}
}

// remove deletes the entry of source file path.
func (s *Store) remove(path, name string) error {
	if err := os.Remove(name); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("delete test cases: %w", err)
	}
	if s.index != nil {
		delete(s.index, path)
	}
	return nil
}

func (s *Store) read(name string) (file, bool) {
	data, err := os.ReadFile(name)
	if err != nil {
		return file{}, false
	}
	var f file
	if json.Unmarshal(data, &f) != nil || f.Path == "" {
		return file{}, false
	}
	if f.Cases == nil {
		f.Cases = []api.TestCase{}
	}
	return f, true
}

// write stores an entry atomically (temp file + rename).
func (s *Store) write(f file) error {
	if err := os.MkdirAll(s.dir, 0o700); err != nil {
		return fmt.Errorf("create the test cases folder: %w", err)
	}
	data, err := json.Marshal(f)
	if err != nil {
		return err
	}
	if err := fsutil.WriteFile(s.name(f.Path), data, 0o600); err != nil {
		return fmt.Errorf("save test cases: %w", err)
	}
	if s.index != nil {
		s.index[f.Path] = s.name(f.Path)
	}
	return nil
}
