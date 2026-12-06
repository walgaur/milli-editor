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
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/pelletier/go-toml/v2"

	"milli/internal/api"
)

const (
	configFile   = "config.toml"
	tokenFile    = "token"
	settingsFile = "settings.toml"
	stateFile    = "state.toml"

	// DefaultPort is the port used when neither config.toml nor --port set one.
	DefaultPort = 7070
)

// Config is the server configuration stored in config.toml.
type Config struct {
	Port int `json:"port" toml:"port"`
	// Host is where milli listens: "" or 127.0.0.1 = this machine only; "0.0.0.0" = every
	// network interface (reachable from other machines).
	Host string `json:"host,omitempty" toml:"host,omitempty"`
	// PublicURL is the address users open when milli is behind a domain or a reverse
	// proxy, e.g. "https://milli.example.com".
	PublicURL string `json:"publicURL,omitempty" toml:"public_url,omitempty"`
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

// Config loads config.toml, filling defaults for missing values.
func (s *Store) Config() (Config, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cfg := Config{Port: DefaultPort}
	if err := s.read(configFile, &cfg); err != nil {
		return Config{}, err
	}
	if cfg.Port <= 0 || cfg.Port > 65535 {
		cfg.Port = DefaultPort
	}
	return cfg, nil
}

// ConfigPath is the full path of config.toml.
func (s *Store) ConfigPath() string { return s.path(configFile) }

// UpdateConfig changes config.toml through fn (which sees it with defaults filled in) and
// saves it. fn's error leaves the file untouched.
func (s *Store) UpdateConfig(fn func(*Config) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	cfg := Config{Port: DefaultPort}
	if err := s.read(configFile, &cfg); err != nil {
		return err
	}
	if err := fn(&cfg); err != nil {
		return err
	}
	return s.write(configFile, cfg)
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

// Settings loads settings.toml merged over the defaults.
func (s *Store) Settings() (api.Settings, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.settingsLocked()
}

func (s *Store) settingsLocked() (api.Settings, error) {
	st := Defaults(s.langDefaults)
	if err := s.read(settingsFile, &st); err != nil {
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
	// A hand-edited file with a mistake isn't overwritten: that would lose the edit.
	if _, err := s.settingsLocked(); err != nil {
		return api.Settings{}, fmt.Errorf("fix it first: %w", err)
	}
	if err := s.write(settingsFile, st); err != nil {
		return api.Settings{}, err
	}
	return st, nil
}

// State loads state.toml.
func (s *Store) State() (api.State, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.stateLocked()
}

func (s *Store) stateLocked() (api.State, error) {
	st := api.State{}
	if err := s.read(stateFile, &st); err != nil {
		return api.State{}, err
	}
	if st.LanguageOverrides == nil {
		st.LanguageOverrides = map[string]string{}
	}
	if st.RecentFolders == nil {
		st.RecentFolders = []string{}
	}
	st.Terminal = cleanTerminalLayout(st.Terminal)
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
	if p.Terminal != nil {
		st.Terminal = cleanTerminalLayout(*p.Terminal)
	}
	if err := s.write(stateFile, st); err != nil {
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

// Terminal layout limits.
const (
	// MaxTerminalTabs and MaxPanesPerTab bound the layout (MaxTerminals bounds running ones).
	MaxTerminalTabs = 10
	MaxPanesPerTab  = 4
	maxSplitDepth   = 3
)

// cleanTerminalLayout keeps a terminal layout in range: sizes, a few tabs of a few panes,
// splits that are "row" or "column" with one size per pane.
func cleanTerminalLayout(l api.TerminalLayout) api.TerminalLayout {
	if l.DropdownHeight == 0 {
		l.DropdownHeight = 45
	}
	l.DropdownHeight = clamp(l.DropdownHeight, 10, 95)
	if l.PanelHeight == 0 {
		l.PanelHeight = 260
	}
	l.PanelHeight = clamp(l.PanelHeight, 80, 4000)
	tabs := []api.TerminalTab{}
	for _, t := range l.Tabs {
		leaves := 0
		root, ok := cleanPane(t.Root, 0, &leaves)
		if !ok || len(tabs) == MaxTerminalTabs {
			continue
		}
		t.Root = root
		t.Focused = cleanID(t.Focused)
		t.Name = cleanTabName(t.Name)
		tabs = append(tabs, t)
	}
	l.Tabs = tabs
	l.Active = clamp(l.Active, 0, max(len(tabs)-1, 0))
	if len(tabs) == 0 {
		l.Maximized = false
	}
	return l
}

// MaxTabNameLength bounds a terminal tab's name (in characters).
const MaxTabNameLength = 40

// cleanTabName trims a tab name, drops control characters and keeps it short.
func cleanTabName(name string) string {
	name = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, name)
	name = strings.TrimSpace(name)
	if r := []rune(name); len(r) > MaxTabNameLength {
		name = strings.TrimSpace(string(r[:MaxTabNameLength]))
	}
	return name
}

// cleanPane cleans one pane; ok is false if nothing usable is left of it.
func cleanPane(p api.TerminalPane, depth int, leaves *int) (api.TerminalPane, bool) {
	if p.Split == "" {
		if *leaves >= MaxPanesPerTab {
			return api.TerminalPane{}, false
		}
		*leaves++
		cwd := p.Cwd
		if len(cwd) > 4096 || strings.ContainsAny(cwd, "\x00\n\r") || !strings.HasPrefix(cwd, "/") {
			cwd = ""
		}
		return api.TerminalPane{Session: cleanID(p.Session), Cwd: cwd}, true
	}
	if (p.Split != "row" && p.Split != "column") || depth >= maxSplitDepth {
		return api.TerminalPane{}, false
	}
	out := api.TerminalPane{Split: p.Split}
	var sizes []float64
	for i, c := range p.Children {
		child, ok := cleanPane(c, depth+1, leaves)
		if !ok {
			continue
		}
		size := 0.0
		if i < len(p.Sizes) {
			size = p.Sizes[i]
		}
		out.Children = append(out.Children, child)
		sizes = append(sizes, size)
	}
	switch len(out.Children) {
	case 0:
		return api.TerminalPane{}, false
	case 1:
		return out.Children[0], true // a split of one is just that pane
	}
	// Sizes: fractions that add up to 1, none tiny; otherwise equal.
	total := 0.0
	for _, v := range sizes {
		if v < 0.05 || v > 1 {
			total = -1
			break
		}
		total += v
	}
	for i := range sizes {
		if total <= 0 {
			sizes[i] = 1 / float64(len(sizes))
		} else {
			sizes[i] /= total
		}
	}
	out.Sizes = sizes
	return out, true
}

// cleanID keeps a terminal id if it looks like one.
func cleanID(id string) string {
	if len(id) > 64 || strings.ContainsFunc(id, func(r rune) bool {
		return (r < 'a' || r > 'z') && (r < '0' || r > '9') && r != '-'
	}) {
		return ""
	}
	return id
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
	return s.write(stateFile, st)
}

func (s *Store) path(name string) string { return filepath.Join(s.dir, name) }

// headers start each file: what it is and how it's changed (Milli rewrites the files,
// so these are the only comments that stay).
var headers = map[string]string{
	configFile: "# Milli's server: where it listens and how it's reached.\n" +
		"# Change it with `milli config set <setting> <value>` (or here), then restart Milli.\n",
	settingsFile: "# Milli settings. Change them in Settings (Ctrl+,) or here: Milli picks\n" +
		"# up changes when the page is reloaded. Milli rewrites this file when a setting\n" +
		"# changes, so comments of your own aren't kept.\n" +
		"# Copy it to another computer to set Milli up the same way there.\n",
	stateFile: "# What Milli remembers between sessions: the last folder, panel sizes, the timer.\n" +
		"# Milli rewrites this file as you work; settings are in settings.toml.\n",
}

// read decodes a file over v; a missing file leaves v untouched. A file from an older
// Milli (the same name, .json) is read instead and moved to TOML.
func (s *Store) read(name string, v any) error {
	data, err := os.ReadFile(s.path(name))
	if errors.Is(err, fs.ErrNotExist) {
		return s.migrate(name, v)
	}
	if err != nil {
		return fmt.Errorf("read %s: %w", name, err)
	}
	if err := toml.Unmarshal(data, v); err != nil {
		where := s.shownPath(name)
		var de *toml.DecodeError
		if errors.As(err, &de) {
			line, col := de.Position()
			return fmt.Errorf("%s, line %d column %d: %s%s", where, line, col, strings.TrimPrefix(de.Error(), "toml: "), quoteHint(data, line))
		}
		return fmt.Errorf("%s: %s", where, strings.TrimPrefix(err.Error(), "toml: "))
	}
	return nil
}

// unquoted is a line setting a key to text without quotes ("theme = dark").
var unquoted = regexp.MustCompile(`^\s*([A-Za-z0-9_-]+)\s*=\s*([A-Za-z][^#]*?)\s*(#.*)?$`)

// quoteHint suggests quotes when the line with the mistake is text without them: TOML
// reports that as a bad number or value, which doesn't say what to do.
func quoteHint(data []byte, line int) string {
	lines := strings.Split(string(data), "\n")
	if line < 1 || line > len(lines) {
		return ""
	}
	m := unquoted.FindStringSubmatch(lines[line-1])
	if m == nil || m[2] == "true" || m[2] == "false" || m[2] == "inf" || m[2] == "nan" {
		return ""
	}
	return fmt.Sprintf(" (text needs quotes: %s = '%s')", m[1], m[2])
}

// shownPath is a file's path for messages, with the home folder as ~.
func (s *Store) shownPath(name string) string {
	p := s.path(name)
	if home, err := os.UserHomeDir(); err == nil && home != "/" {
		if rest, ok := strings.CutPrefix(p, home+"/"); ok {
			return "~/" + rest
		}
	}
	return p
}

// migrate reads name's older JSON file (config.json for config.toml) over v, writes it
// as TOML and removes the JSON file. No JSON file: v is left untouched.
func (s *Store) migrate(name string, v any) error {
	old := strings.TrimSuffix(name, ".toml") + ".json"
	data, err := os.ReadFile(s.path(old))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("read %s: %w", old, err)
	}
	if len(strings.TrimSpace(string(data))) > 0 {
		if err := json.Unmarshal(data, v); err != nil {
			return fmt.Errorf("parse %s: %w", s.path(old), err)
		}
	}
	if err := s.write(name, v); err != nil {
		return err
	}
	_ = os.Remove(s.path(old))
	return nil
}

func (s *Store) write(name string, v any) error {
	data, err := toml.Marshal(v)
	if err != nil {
		return fmt.Errorf("encode %s: %w", name, err)
	}
	data = append([]byte(headers[name]+"\n"), data...)
	if err := writeFileAtomic(s.path(name), data, 0o600); err != nil {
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
