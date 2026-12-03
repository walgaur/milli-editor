// Package testcases keeps each source file's test cases in milli's data folder
// (~/.local/share/milli/cases, or $XDG_DATA_HOME/milli/cases), one JSON file per source
// file, named by a hash of the file's absolute path. Cases are the user's own work, so
// they live with user data, not in the cache. An unreadable entry means "no cases", and
// nothing is ever written into the user's folders.
package testcases

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"milli/internal/api"
)

// Errors returned by Put.
var (
	ErrTooMany  = fmt.Errorf("at most %d test cases per file", api.MaxTestCases)
	ErrTooLarge = fmt.Errorf("a test case can be at most %d KB (input and expected output together)", api.MaxTestCaseBytes/1024)
	ErrBadID    = errors.New("test case ids must be unique and non-empty")
)

// file is the on-disk format of one source file's cases.
type file struct {
	Path    string         `json:"path"` // absolute path of the source file
	Cases   []api.TestCase `json:"cases"`
	Updated time.Time      `json:"updated"`
}

// Store reads and writes test cases. It is safe for concurrent use.
type Store struct {
	dir string
	mu  sync.Mutex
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
	data, err := os.ReadFile(from)
	if err != nil {
		return err
	}
	if err := writeFileAtomic(to, data); err != nil {
		return err
	}
	return os.Remove(from)
}

// NewStore keeps cases under dir (created on first write).
func NewStore(dir string) *Store { return &Store{dir: dir} }

// Validate checks the case limits.
func Validate(cases []api.TestCase) error {
	if len(cases) > api.MaxTestCases {
		return ErrTooMany
	}
	seen := make(map[string]bool, len(cases))
	for _, c := range cases {
		if c.ID == "" || len(c.ID) > 64 || seen[c.ID] {
			return ErrBadID
		}
		seen[c.ID] = true
		if len(c.Input)+len(c.Expected) > api.MaxTestCaseBytes {
			return ErrTooLarge
		}
	}
	return nil
}

func (s *Store) name(abs string) string {
	sum := sha256.Sum256([]byte(abs))
	return filepath.Join(s.dir, hex.EncodeToString(sum[:16])+".json")
}

// Get returns the cases of a source file (none when there are none or its entry is
// unreadable).
func (s *Store) Get(abs string) []api.TestCase {
	s.mu.Lock()
	defer s.mu.Unlock()
	f, ok := s.read(s.name(abs))
	if !ok || f.Path != abs {
		return []api.TestCase{}
	}
	return f.Cases
}

// Put replaces a source file's cases; no cases removes its entry.
func (s *Store) Put(abs string, cases []api.TestCase) error {
	if err := Validate(cases); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(cases) == 0 {
		return removeIfExists(s.name(abs))
	}
	return s.write(file{Path: abs, Cases: cases, Updated: time.Now().UTC()})
}

// Move re-keys the cases of a renamed or moved file, or of every file under a renamed
// or moved folder. Best effort: entries that can't be moved are left behind.
func (s *Store) Move(from, to string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.each(from, func(name string, f file) {
		f.Path = to + strings.TrimPrefix(f.Path, from)
		if s.write(f) == nil && s.name(f.Path) != name {
			_ = os.Remove(name)
		}
	})
}

// Copy gives a duplicated file (or every file under a duplicated folder) the cases of its
// original. Best effort.
func (s *Store) Copy(from, to string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.each(from, func(_ string, f file) {
		f.Path = to + strings.TrimPrefix(f.Path, from)
		_ = s.write(f)
	})
}

// Delete removes the cases of a file, or of every file under a folder.
func (s *Store) Delete(abs string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.each(abs, func(name string, _ file) { _ = os.Remove(name) })
}

// each calls fn for every entry whose source path is abs or lies under it.
func (s *Store) each(abs string, fn func(name string, f file)) {
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return
	}
	prefix := abs + string(filepath.Separator)
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		name := filepath.Join(s.dir, e.Name())
		f, ok := s.read(name)
		if ok && (f.Path == abs || strings.HasPrefix(f.Path, prefix)) {
			fn(name, f)
		}
	}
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
	if err := writeFileAtomic(s.name(f.Path), data); err != nil {
		return fmt.Errorf("save test cases: %w", err)
	}
	return nil
}

// writeFileAtomic writes through a temp file in the same folder and renames it into place,
// so a crash never leaves a half-written file.
func writeFileAtomic(path string, data []byte) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return err
	}
	_, werr := tmp.Write(data)
	cerr := tmp.Close()
	if werr != nil || cerr != nil {
		_ = os.Remove(tmp.Name())
		return errors.Join(werr, cerr)
	}
	if err := os.Rename(tmp.Name(), path); err != nil {
		_ = os.Remove(tmp.Name())
		return err
	}
	return nil
}

func removeIfExists(name string) error {
	if err := os.Remove(name); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("delete test cases: %w", err)
	}
	return nil
}
