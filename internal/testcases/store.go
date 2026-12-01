// Package testcases keeps each source file's test cases in milli's cache folder
// (<user cache dir>/milli/cases), one JSON file per source file, named by a hash of the
// file's absolute path. It's a cache: losing it only loses the cases, so read errors mean
// "no cases" and nothing is ever written into the user's folders.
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

// Store reads and writes cached test cases. It is safe for concurrent use.
type Store struct {
	dir string
	mu  sync.Mutex
}

// DefaultDir is <user cache dir>/milli/cases.
func DefaultDir() (string, error) {
	base, err := os.UserCacheDir()
	if err != nil {
		return "", fmt.Errorf("find cache folder: %w", err)
	}
	return filepath.Join(base, "milli", "cases"), nil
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

// Get returns the cases of a source file (none when there are none or the cache entry is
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
		return fmt.Errorf("create cache folder: %w", err)
	}
	data, err := json.Marshal(f)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(s.dir, ".tmp-*")
	if err != nil {
		return fmt.Errorf("save test cases: %w", err)
	}
	_, werr := tmp.Write(data)
	cerr := tmp.Close()
	if werr != nil || cerr != nil {
		_ = os.Remove(tmp.Name())
		return fmt.Errorf("save test cases: %w", errors.Join(werr, cerr))
	}
	if err := os.Rename(tmp.Name(), s.name(f.Path)); err != nil {
		_ = os.Remove(tmp.Name())
		return fmt.Errorf("save test cases: %w", err)
	}
	return nil
}

func removeIfExists(name string) error {
	if err := os.Remove(name); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("delete test cases: %w", err)
	}
	return nil
}
