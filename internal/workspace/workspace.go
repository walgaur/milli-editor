package workspace

import (
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	"milli/internal/api"
	"milli/internal/fsutil"
	"milli/internal/testcases"
)

// FolderStore persists the folder to reopen and the recently opened folders.
type FolderStore interface {
	// RecentFolders are the opened folders, most recent first, and the one to reopen.
	RecentFolders() (recent []string, last string, err error)
	// SetLastFolder records the folder to reopen ("" = temporary files) and, for a
	// folder, puts it first in the recent folders.
	SetLastFolder(path string) error
}

// CaseStore keeps the test cases of the files of one folder, by each file's absolute path
// (internal/testcases has the real ones). The workspace moves, copies and deletes them
// along with their files.
type CaseStore interface {
	// Get returns a file's cases, their version and where they're kept (Path unset).
	Get(path string) (api.TestCases, error)
	// Put saves a file's cases if the saved ones are still at version base, and returns
	// the new version.
	Put(path string, cases []api.TestCase, base string) (string, error)
	Move(from, to string)
	Copy(from, to string)
	Delete(path string)
}

// OrphanStore is a CaseStore that can list the cases whose file is gone (by absolute
// path) and give them to another file. The open folder's store is one; the temporary
// files' isn't (nothing renames those outside Milli).
type OrphanStore interface {
	Orphans() []api.OrphanFile
	Attach(from, to string) error
}

// CaseStores gives the store of test cases for an open folder, or for the temporary
// files (temporary true) at root.
type CaseStores func(root string, temporary bool) CaseStore

// errNoCases is returned when there is no CaseStore.
var errNoCases = errors.New("test cases aren't kept here")

// CasesDir is Milli's folder inside an open folder (its test cases are in .milli/tests).
// It's hidden in the file tree and quick open, and files in it have no test cases.
const CasesDir = testcases.FolderDir

// maxRecentShown is how many recent folders Info lists.
const maxRecentShown = 8

// Service is the open workspace: a folder the user chose, or temporary files that are
// deleted when milli stops. It is safe for concurrent use.
type Service struct {
	store   FolderStore
	watcher *Watcher
	home    string
	cases   CaseStores        // nil: test cases aren't kept
	cleaner func(base string) // starts a temporary folder's cleaner (SetCleaner); nil: none

	tempMu  sync.Mutex // creating the temporary folder
	boardMu sync.Mutex // a board's save: its check and its write
	mu      sync.RWMutex
	root    string
	// tempBase/tempRoot: the temporary folder, created on first use and kept until Close
	// (switching to a folder and back finds the same files).
	tempBase  string
	tempRoot  string
	keepTemp  bool // Close leaves the temporary files (restarting as a new version)
	temporary bool
	prompt    bool
	missing   string
}

// NewService creates a workspace service; call Init to open the initial folder, and
// Close when milli stops (it deletes the temporary files).
func NewService(store FolderStore, watcher *Watcher) *Service {
	home, _ := os.UserHomeDir()
	return &Service{store: store, watcher: watcher, home: home}
}

// SetTestCases keeps test cases in the stores given by stores, and moves or deletes them
// along with their files. Call it before Init.
func (s *Service) SetTestCases(stores CaseStores) { s.cases = stores }

// caseStore is the store of the test cases of the open folder (nil without stores).
func (s *Service) caseStore() CaseStore {
	if s.cases == nil {
		return nil
	}
	s.mu.RLock()
	root, temporary := s.root, s.temporary
	s.mu.RUnlock()
	return s.cases(root, temporary)
}

// Init reopens the last folder. Without one (first launch, temporary files last time, or
// the folder is gone) it starts with temporary files and asks the user (Info.Prompt).
func (s *Service) Init() error {
	cleanStaleTemporary()
	_, last, err := s.store.RecentFolders()
	if err != nil {
		return err
	}
	if last != "" {
		if info, err := os.Stat(last); err == nil && info.IsDir() {
			return s.Open(last)
		}
	}
	kept, err := s.useTemporary()
	if err != nil {
		return err
	}
	if !kept { // after a restart as a new version the user was already working here
		s.mu.Lock()
		s.prompt = true
		s.missing = last
		s.mu.Unlock()
	}
	return nil
}

// SetCleaner sets what starts a temporary folder's cleaner: a process that deletes the
// folder should Milli end without doing so. Call it before Init.
func (s *Service) SetCleaner(start func(base string)) { s.cleaner = start }

// KeepTemporary makes Close leave the temporary files: Milli is restarting in place as a
// new version, which takes them over.
func (s *Service) KeepTemporary() {
	s.mu.Lock()
	s.keepTemp = true
	s.mu.Unlock()
}

// Close deletes the temporary files and returns how many files were deleted. Call it
// when milli stops.
func (s *Service) Close() (int, error) {
	s.mu.Lock()
	base, root, keep := s.tempBase, s.tempRoot, s.keepTemp
	s.tempBase, s.tempRoot = "", ""
	s.mu.Unlock()
	if base == "" || keep {
		return 0, nil
	}
	if s.cases != nil {
		s.cases(root, true).Delete(root) // temporary files' cases go with them
	}
	n := countFiles(root)
	return n, os.RemoveAll(base)
}

// Open switches the workspace to an absolute directory path.
func (s *Service) Open(path string) error {
	if !filepath.IsAbs(path) {
		return fmt.Errorf("%w: %q is not absolute", ErrInvalidPath, path)
	}
	real, err := filepath.EvalSymlinks(filepath.Clean(path))
	if err != nil {
		return mapFSError(err, path)
	}
	info, err := os.Stat(real)
	if err != nil {
		return mapFSError(err, path)
	}
	if !info.IsDir() {
		return fmt.Errorf("%s: %w", path, ErrNotDir)
	}
	if s.isTemporaryPath(real) {
		return s.UseTemporary()
	}
	if err := s.store.SetLastFolder(real); err != nil {
		return fmt.Errorf("remember folder: %w", err)
	}
	s.setRoot(real, false)
	return nil
}

// UseTemporary switches to the temporary files (created on first use).
func (s *Service) UseTemporary() error {
	if _, err := s.useTemporary(); err != nil {
		return err
	}
	if err := s.store.SetLastFolder(""); err != nil {
		return fmt.Errorf("remember folder: %w", err)
	}
	return nil
}

// useTemporary switches to the temporary files: this Milli's own if it has them (kept:
// still there after a restart as a new version), else a new folder.
func (s *Service) useTemporary() (kept bool, err error) {
	s.tempMu.Lock() // two at once must not each make a folder
	defer s.tempMu.Unlock()
	s.mu.Lock()
	root := s.tempRoot
	s.mu.Unlock()
	if root == "" || !fsutil.Private(root) { // none yet, or something deleted it
		base, newRoot, ok := ownTemporary()
		if !ok {
			if base, newRoot, err = createTemporary(); err != nil {
				return false, err
			}
		}
		kept = ok
		s.mu.Lock()
		s.tempBase, s.tempRoot = base, newRoot
		s.mu.Unlock()
		root = newRoot
		if s.cleaner != nil {
			s.cleaner(base)
		}
	}
	s.setRoot(root, true)
	return kept, nil
}

// setRoot makes root the workspace; any explicit choice ends the startup prompt.
func (s *Service) setRoot(root string, temporary bool) {
	s.mu.Lock()
	s.root = root
	s.temporary = temporary
	s.prompt = false
	s.missing = ""
	s.mu.Unlock()
	if s.watcher != nil {
		s.watcher.SetRoot(root)
	}
}

func (s *Service) isTemporaryPath(path string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.tempBase != "" && (path == s.tempRoot || strings.HasPrefix(path, s.tempBase+string(filepath.Separator)) || path == s.tempBase)
}

// MoveTemporary moves the temporary files into a folder and opens it. Existing files are
// only replaced with overwrite; otherwise a *MoveConflictError lists them.
func (s *Service) MoveTemporary(path string, overwrite bool) error {
	s.mu.RLock()
	src, temporary := s.root, s.temporary
	s.mu.RUnlock()
	if !temporary {
		return ErrNotTemporary
	}
	if !filepath.IsAbs(path) {
		return fmt.Errorf("%w: %q is not absolute", ErrInvalidPath, path)
	}
	dst, err := filepath.EvalSymlinks(filepath.Clean(path))
	if err != nil {
		return mapFSError(err, path)
	}
	if info, err := os.Stat(dst); err != nil {
		return mapFSError(err, path)
	} else if !info.IsDir() {
		return fmt.Errorf("%s: %w", path, ErrNotDir)
	}
	if s.isTemporaryPath(dst) {
		return fmt.Errorf("%w: choose a folder outside the temporary files", ErrInvalidPath)
	}
	items, conflicts, err := planMove(src, dst)
	if err != nil {
		return err
	}
	if len(conflicts) > 0 && !overwrite {
		return &MoveConflictError{Folder: dst, Paths: conflicts}
	}
	if err := moveFiles(items); err != nil {
		return fmt.Errorf("move files: %w", err)
	}
	if s.cases != nil {
		// Re-keyed in the data folder; they move into the folder's own when first read.
		s.cases(src, true).Move(src, dst)
	}
	return s.Open(dst)
}

// Reveal shows a workspace path ("" = the folder itself) in the OS file manager.
func (s *Service) Reveal(rel string) error {
	abs, err := Resolve(s.Root(), rel)
	if err != nil {
		return err
	}
	info, err := os.Stat(abs)
	if err != nil {
		return mapFSError(err, rel)
	}
	return startReveal(abs, info.IsDir())
}

// Info describes the open workspace.
func (s *Service) Info() api.Workspace {
	s.mu.RLock()
	ws := api.Workspace{
		Root:      s.root,
		Name:      filepath.Base(s.root),
		Sep:       string(filepath.Separator),
		Temporary: s.temporary,
		Prompt:    s.prompt,
		Missing:   s.missing,
		Home:      s.home,
		Recent:    []string{},
	}
	s.mu.RUnlock()
	if ws.Temporary {
		ws.Name = "Temporary files"
	}
	if recent, _, err := s.store.RecentFolders(); err == nil {
		for _, p := range recent {
			if len(ws.Recent) == maxRecentShown {
				break
			}
			if p == ws.Root || p == ws.Missing {
				continue
			}
			if info, err := os.Stat(p); err == nil && info.IsDir() {
				ws.Recent = append(ws.Recent, p)
			}
		}
	}
	return ws
}

// Root returns the absolute path of the open folder.
func (s *Service) Root() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.root
}

func (s *Service) files() Files { return Files{root: s.Root()} }

// ListFiles lists every file in the open folder (quick open).
func (s *Service) ListFiles() (api.FileList, error) { return s.files().ListFiles() }

// Tree lists one directory level and starts watching that directory.
func (s *Service) Tree(rel string) (api.TreeResult, error) {
	res, abs, err := s.files().Tree(rel)
	if err == nil && s.watcher != nil {
		s.watcher.Watch(abs)
	}
	return res, err
}

// Read returns a file's content and version, and watches its folder: the file is open in the
// page, which wants to know when it changes (or comes back, if it isn't there now).
func (s *Service) Read(rel string) (api.FileContent, error) {
	files := s.files()
	if s.watcher != nil {
		if abs, err := Resolve(files.root, rel); err == nil && abs != files.root {
			s.watcher.Watch(filepath.Dir(abs)) // first, so no change falls in between
		}
	}
	return files.Read(rel)
}

// Save writes a file with conflict detection.
func (s *Service) Save(req api.SaveFileRequest) (api.FileVersion, error) {
	return s.files().Save(req.Path, req.Content, req.BaseVersion)
}

// CreateFile creates an empty file.
func (s *Service) CreateFile(rel string) (api.FileVersion, error) {
	s.startedWriting()
	return s.files().CreateFile(rel)
}

// CreateDir creates a folder.
func (s *Service) CreateDir(rel string) error {
	s.startedWriting()
	return s.files().CreateDir(rel)
}

// startedWriting: creating files without answering the startup prompt means "use the
// temporary files", so the prompt isn't shown again.
func (s *Service) startedWriting() {
	s.mu.Lock()
	s.prompt = false
	s.mu.Unlock()
}

// Rename moves a file or folder (and the test cases of the files in it).
func (s *Service) Rename(from, to string) error {
	root := s.Root()
	if err := (Files{root: root}).Rename(from, to); err != nil {
		return err
	}
	if cases := s.caseStore(); cases != nil {
		fromAbs, err1 := Resolve(root, from)
		toAbs, err2 := Resolve(root, to)
		if err1 == nil && err2 == nil {
			cases.Move(fromAbs, toAbs)
		}
	}
	return nil
}

// Duplicate copies a file or folder next to itself ("_copy" name) with the test cases of its
// files, and returns the copy's path.
func (s *Service) Duplicate(rel string) (string, error) {
	s.startedWriting()
	root := s.Root()
	dst, err := (Files{root: root}).Duplicate(rel)
	if err != nil {
		return "", err
	}
	if cases := s.caseStore(); cases != nil {
		srcAbs, err1 := Resolve(root, rel)
		dstAbs, err2 := Resolve(root, dst)
		if err1 == nil && err2 == nil {
			cases.Copy(srcAbs, dstAbs)
		}
	}
	return dst, nil
}

// Delete removes a file or folder (and the test cases of the files in it).
func (s *Service) Delete(rel string) error {
	root := s.Root()
	abs, resolveErr := Resolve(root, rel)
	if err := (Files{root: root}).Delete(rel); err != nil {
		return err
	}
	if cases := s.caseStore(); cases != nil && resolveErr == nil && abs != root {
		cases.Delete(abs)
	}
	return nil
}

// TestCases returns a file's saved test cases, their version and where they're kept.
func (s *Service) TestCases(rel string) (api.TestCases, error) {
	abs, err := s.casePath(rel)
	if err != nil {
		return api.TestCases{}, err
	}
	out := api.TestCases{Cases: []api.TestCase{}}
	if cases := s.caseStore(); cases != nil {
		out, err = cases.Get(abs)
		s.watchCases(out.File) // an unreadable file too: fixing it is a change
		if err != nil {
			return api.TestCases{}, err
		}
	}
	out.Path = rel
	return out, nil
}

// watchCases watches the folder of a test case file (hidden in the file tree, so not watched
// otherwise): the page reloads the cases when they change outside Milli, e.g. with a git pull.
func (s *Service) watchCases(file string) {
	if file != "" && s.watcher != nil {
		s.watcher.Watch(filepath.Join(s.Root(), filepath.FromSlash(path.Dir(file))))
	}
}

// SaveTestCases replaces a file's saved test cases (from the version in.Version), and
// returns the new version.
func (s *Service) SaveTestCases(in api.TestCases) (string, error) {
	abs, err := s.casePath(in.Path)
	if err != nil {
		return "", err
	}
	cases := s.caseStore()
	if cases == nil {
		return "", errNoCases
	}
	return cases.Put(abs, in.Cases, in.Version)
}

// DeleteTestCases removes a file's saved test cases (a file that's gone: see Orphans).
func (s *Service) DeleteTestCases(rel string) error {
	abs, err := s.casePath(rel)
	if err != nil {
		return err
	}
	if cases := s.caseStore(); cases != nil {
		cases.Delete(abs)
	}
	return nil
}

// OrphanTestCases lists the saved test cases whose file is gone: renamed, moved or deleted
// outside Milli, which can't tell.
func (s *Service) OrphanTestCases() api.OrphanCases {
	out := api.OrphanCases{Files: []api.OrphanFile{}}
	store, ok := s.caseStore().(OrphanStore)
	if !ok {
		return out
	}
	root := s.Root()
	for _, o := range store.Orphans() {
		if rel, ok := toRel(root, o.Path); ok && rel != "" {
			o.Path = rel
			out.Files = append(out.Files, o)
		}
	}
	slices.SortFunc(out.Files, func(a, b api.OrphanFile) int { return strings.Compare(a.Path, b.Path) })
	return out
}

// AttachTestCases gives the test cases of a file that's gone to another file.
func (s *Service) AttachTestCases(in api.AttachTestCases) error {
	from, err := s.casePath(in.From)
	if err != nil {
		return err
	}
	to, err := s.casePath(in.To)
	if err != nil {
		return err
	}
	if info, err := os.Stat(to); err != nil {
		return mapFSError(err, in.To)
	} else if info.IsDir() {
		return fmt.Errorf("%s: %w", in.To, ErrIsDir)
	}
	store, ok := s.caseStore().(OrphanStore)
	if !ok {
		return errNoCases
	}
	return store.Attach(from, to)
}

// casePath is the absolute path test cases are keyed by: a file in the open folder, not
// in Milli's own folder.
func (s *Service) casePath(rel string) (string, error) {
	root := s.Root()
	abs, err := Resolve(root, rel)
	if err != nil {
		return "", err
	}
	if abs == root {
		return "", fmt.Errorf("%w: test cases belong to a file", ErrInvalidPath)
	}
	if r, _ := toRel(root, abs); r == CasesDir || strings.HasPrefix(r, CasesDir+"/") {
		return "", fmt.Errorf("%w: files in %s have no test cases", ErrInvalidPath, CasesDir)
	}
	return abs, nil
}

// Browse lists directories for the Open Folder dialog.
func (s *Service) Browse(path string) (api.BrowseResult, error) { return Browse(path) }

// MakeFolder creates a folder from the Open Folder dialog.
func (s *Service) MakeFolder(parent, name string) (string, error) { return MakeFolder(parent, name) }

// Events subscribes to change events of the open folder (none without a watcher).
func (s *Service) Events() (<-chan api.FSEvent, func()) {
	if s.watcher == nil {
		return make(chan api.FSEvent), func() {}
	}
	return s.watcher.Subscribe()
}
