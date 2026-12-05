// Package settings owns milli's config directory: server config, access token,
// user settings and UI state. Nothing is ever written outside this directory.
package settings

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"milli/internal/api"
)

const (
	configFile   = "config.json"
	tokenFile    = "token"
	settingsFile = "settings.json"
	stateFile    = "state.json"

	// DefaultPort is the port used when neither config.json nor --port set one.
	DefaultPort = 7070
)

// Config is the server configuration stored in config.json.
type Config struct {
	Port int `json:"port"`
	// Host is where milli listens: "" or 127.0.0.1 = this machine only; "0.0.0.0" = every
	// network interface (reachable from other machines).
	Host string `json:"host,omitempty"`
	// PublicURL is the address users open when milli is behind a domain or a reverse
	// proxy, e.g. "https://milli.example.com".
	PublicURL string `json:"publicURL,omitempty"`
}

// DefaultDir returns the OS config directory for milli (e.g. ~/.config/milli on Linux).
func DefaultDir() (string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return "", fmt.Errorf("locate user config dir: %w", err)
	}
	return filepath.Join(base, "milli"), nil
}

// Store reads and writes everything in the config directory. It is safe for concurrent use.
type Store struct {
	dir          string
	langDefaults map[string]string
	mu           sync.Mutex

	tokMu    sync.Mutex
	tokCache string
	tokMtime time.Time
	tokSize  int64
}

// NewStore opens (and creates if needed) the config directory. langDefaults maps
// language ids to their default flags and is used to fill in missing settings.
func NewStore(dir string, langDefaults map[string]string) (*Store, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("create config dir %s: %w", dir, err)
	}
	return &Store{dir: dir, langDefaults: langDefaults}, nil
}

// Dir returns the config directory path.
func (s *Store) Dir() string { return s.dir }

// Config loads config.json, filling defaults for missing values.
func (s *Store) Config() (Config, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cfg := Config{Port: DefaultPort}
	if err := s.readJSON(configFile, &cfg); err != nil {
		return Config{}, err
	}
	if cfg.Port <= 0 || cfg.Port > 65535 {
		cfg.Port = DefaultPort
	}
	return cfg, nil
}

// ConfigPath is the full path of config.json.
func (s *Store) ConfigPath() string { return s.path(configFile) }

// UpdateConfig changes config.json through fn (which sees it with defaults filled in) and
// saves it. fn's error leaves the file untouched.
func (s *Store) UpdateConfig(fn func(*Config) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	cfg := Config{Port: DefaultPort}
	if err := s.readJSON(configFile, &cfg); err != nil {
		return err
	}
	if err := fn(&cfg); err != nil {
		return err
	}
	return s.writeJSON(configFile, cfg)
}

// Token returns the persisted access token, generating and saving one on first use.
func (s *Store) Token() (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	data, err := os.ReadFile(s.path(tokenFile))
	if err == nil {
		if tok := strings.TrimSpace(string(data)); tok != "" {
			return tok, nil
		}
	} else if !errors.Is(err, fs.ErrNotExist) {
		return "", fmt.Errorf("read token: %w", err)
	}
	return s.writeNewTokenLocked()
}

// CurrentToken returns the token for request checks. It re-reads the token file only when
// it changed on disk, so `milli token regenerate` applies to a running server.
// It returns "" (rejecting every request) if the token cannot be read.
func (s *Store) CurrentToken() string {
	info, err := os.Stat(s.path(tokenFile))
	if err != nil {
		return ""
	}
	s.tokMu.Lock()
	defer s.tokMu.Unlock()
	if s.tokCache != "" && info.ModTime().Equal(s.tokMtime) && info.Size() == s.tokSize {
		return s.tokCache
	}
	tok, err := s.Token()
	if err != nil {
		return ""
	}
	s.tokCache, s.tokMtime, s.tokSize = tok, info.ModTime(), info.Size()
	return tok
}

// RegenerateToken replaces the token, invalidating previously printed links.
func (s *Store) RegenerateToken() (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.writeNewTokenLocked()
}

func (s *Store) writeNewTokenLocked() (string, error) {
	buf := make([]byte, 24)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("generate token: %w", err)
	}
	tok := hex.EncodeToString(buf)
	if err := writeFileAtomic(s.path(tokenFile), []byte(tok+"\n"), 0o600); err != nil {
		return "", fmt.Errorf("save token: %w", err)
	}
	return tok, nil
}

// Settings loads settings.json merged over the defaults.
func (s *Store) Settings() (api.Settings, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.settingsLocked()
}

func (s *Store) settingsLocked() (api.Settings, error) {
	st := Defaults(s.langDefaults)
	if err := s.readJSON(settingsFile, &st); err != nil {
		return api.Settings{}, err
	}
	return Normalize(st, s.langDefaults), nil
}

// SaveSettings validates and persists a full settings document, returning what was saved.
func (s *Store) SaveSettings(st api.Settings) (api.Settings, error) {
	if err := Validate(st); err != nil {
		return api.Settings{}, err
	}
	st = Normalize(st, s.langDefaults)
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.writeJSON(settingsFile, st); err != nil {
		return api.Settings{}, err
	}
	return st, nil
}

// State loads state.json.
func (s *Store) State() (api.State, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.stateLocked()
}

func (s *Store) stateLocked() (api.State, error) {
	st := api.State{}
	if err := s.readJSON(stateFile, &st); err != nil {
		return api.State{}, err
	}
	if st.LanguageOverrides == nil {
		st.LanguageOverrides = map[string]string{}
	}
	if st.RecentFolders == nil {
		st.RecentFolders = []string{}
	}
	return st, nil
}

// PatchState applies a partial update and returns the resulting state.
func (s *Store) PatchState(p api.StatePatch) (api.State, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.stateLocked()
	if err != nil {
		return api.State{}, err
	}
	for path, lang := range p.LanguageOverrides {
		if lang == "" {
			delete(st.LanguageOverrides, path)
		} else {
			st.LanguageOverrides[path] = lang
		}
	}
	if p.ExplorerWidth != nil {
		st.ExplorerWidth = clamp(*p.ExplorerWidth, 0, 4000)
	}
	if p.IOPanelWidth != nil {
		st.IOPanelWidth = clamp(*p.IOPanelWidth, 0, 4000)
	}
	if p.StdinHeight != nil {
		st.StdinHeight = clamp(*p.StdinHeight, 0, 4000)
	}
	setIf(&st.IOPanelCollapsed, p.IOPanelCollapsed)
	setIf(&st.StdinCollapsed, p.StdinCollapsed)
	setIf(&st.OutputCollapsed, p.OutputCollapsed)
	if p.IOMode != nil && (*p.IOMode == "io" || *p.IOMode == "console") {
		st.IOMode = *p.IOMode
	}
	setIf(&st.TestCases, p.TestCases)
	if p.Timer != nil {
		st.Timer = cleanTimer(*p.Timer)
	}
	if err := s.writeJSON(stateFile, st); err != nil {
		return api.State{}, err
	}
	return st, nil
}

// maxTimer bounds the timer's times (100 hours).
const maxTimer = 100 * 60 * 60 * 1000

// cleanTimer keeps a timer's values in range.
func cleanTimer(t api.Timer) api.Timer {
	if t.Mode != "countdown" {
		t.Mode = "stopwatch"
	}
	t.Duration = min(max(t.Duration, 0), maxTimer)
	t.Elapsed = min(max(t.Elapsed, 0), maxTimer)
	t.StartedAt = max(t.StartedAt, 0)
	return t
}

// MaxRecentFolders is how many recently opened folders are remembered.
const MaxRecentFolders = 10

// SetLastFolder records the folder to reopen at startup ("" = none: temporary files) and
// moves it to the front of the recent folders.
func (s *Store) SetLastFolder(path string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.stateLocked()
	if err != nil {
		return err
	}
	st.LastFolder = path
	if path != "" {
		recent := []string{path}
		for _, p := range st.RecentFolders {
			if p != path && len(recent) < MaxRecentFolders {
				recent = append(recent, p)
			}
		}
		st.RecentFolders = recent
	}
	return s.writeJSON(stateFile, st)
}

func (s *Store) path(name string) string { return filepath.Join(s.dir, name) }

// readJSON decodes a file over v; a missing file leaves v untouched.
func (s *Store) readJSON(name string, v any) error {
	data, err := os.ReadFile(s.path(name))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("read %s: %w", name, err)
	}
	if len(strings.TrimSpace(string(data))) == 0 {
		return nil
	}
	if err := json.Unmarshal(data, v); err != nil {
		return fmt.Errorf("parse %s: %w", name, err)
	}
	return nil
}

func (s *Store) writeJSON(name string, v any) error {
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return fmt.Errorf("encode %s: %w", name, err)
	}
	if err := writeFileAtomic(s.path(name), append(data, '\n'), 0o600); err != nil {
		return fmt.Errorf("write %s: %w", name, err)
	}
	return nil
}

// writeFileAtomic writes to a temp file in the same directory and renames it into place.
func writeFileAtomic(path string, data []byte, perm os.FileMode) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".tmp-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName) // no-op after a successful rename
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Chmod(perm); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmpName, path)
}

func setIf[T any](dst *T, v *T) {
	if v != nil {
		*dst = *v
	}
}

func clamp(v, lo, hi int) int {
	return max(lo, min(v, hi))
}
