package workspace

import (
	"fmt"
	"os"
	"path/filepath"
	"sync"

	"milli/internal/api"
)

// DefaultFolderName is the folder opened (and created) in the home dir on first launch.
const DefaultFolderName = "milli"

// FolderStore persists the last opened folder.
type FolderStore interface {
	State() (api.State, error)
	SetLastFolder(path string) error
}

// Service is the open workspace. It is safe for concurrent use.
type Service struct {
	store   FolderStore
	watcher *Watcher

	mu   sync.RWMutex
	root string
}

// NewService creates a workspace service; call Init to open the initial folder.
func NewService(store FolderStore, watcher *Watcher) *Service {
	return &Service{store: store, watcher: watcher}
}

// Init reopens the last folder or, on first launch (or if it is gone), ~/milli.
func (s *Service) Init() error {
	st, err := s.store.State()
	if err != nil {
		return err
	}
	if st.LastFolder != "" {
		if info, err := os.Stat(st.LastFolder); err == nil && info.IsDir() {
			return s.Open(st.LastFolder)
		}
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return fmt.Errorf("locate home dir: %w", err)
	}
	def := filepath.Join(home, DefaultFolderName)
	if err := os.MkdirAll(def, 0o755); err != nil {
		return fmt.Errorf("create default folder: %w", err)
	}
	return s.Open(def)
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
	s.mu.Lock()
	s.root = real
	s.mu.Unlock()
	if s.watcher != nil {
		s.watcher.SetRoot(real)
	}
	if err := s.store.SetLastFolder(real); err != nil {
		return fmt.Errorf("remember folder: %w", err)
	}
	return nil
}

// Info describes the open folder.
func (s *Service) Info() api.Workspace {
	root := s.Root()
	return api.Workspace{Root: root, Name: filepath.Base(root), Sep: string(filepath.Separator)}
}

// Root returns the absolute path of the open folder.
func (s *Service) Root() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.root
}

func (s *Service) files() Files { return Files{root: s.Root()} }

// Tree lists one directory level and starts watching that directory.
func (s *Service) Tree(rel string) (api.TreeResult, error) {
	res, abs, err := s.files().Tree(rel)
	if err == nil && s.watcher != nil {
		s.watcher.Watch(abs)
	}
	return res, err
}

// Read returns a file's content and version.
func (s *Service) Read(rel string) (api.FileContent, error) { return s.files().Read(rel) }

// Save writes a file with conflict detection.
func (s *Service) Save(req api.SaveFileRequest) (api.FileVersion, error) {
	return s.files().Save(req.Path, req.Content, req.BaseVersion)
}

// CreateFile creates an empty file.
func (s *Service) CreateFile(rel string) (api.FileVersion, error) { return s.files().CreateFile(rel) }

// CreateDir creates a folder.
func (s *Service) CreateDir(rel string) error { return s.files().CreateDir(rel) }

// Rename moves a file or folder.
func (s *Service) Rename(from, to string) error { return s.files().Rename(from, to) }

// Delete removes a file or folder.
func (s *Service) Delete(rel string) error { return s.files().Delete(rel) }

// Browse lists directories for the Open Folder dialog.
func (s *Service) Browse(path string) (api.BrowseResult, error) { return Browse(path) }

// Events subscribes to change events of the open folder.
func (s *Service) Events() (<-chan api.FSEvent, func()) { return s.watcher.Subscribe() }
