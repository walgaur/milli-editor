// Package settings owns Milli's config folder, ~/.config/milli:
//
//   - config.toml: where the server listens (config.go)
//   - token: the key the tray uses for its requests to the server (token.go)
//   - settings.toml: the user's settings (settings.go, checked by rules.go)
//   - login.toml: how signing in works (login.go)
//
// and its state folder, ~/.local/state/milli:
//
//   - state.toml, folders/: what Milli remembers between sessions, and per folder (state.go)
//   - session.toml: the signed-in session (login.go)
//
// The files are meant to be read and edited by hand too, so each starts with a comment
// saying what it is, and a mistake in one is reported with its line and never
// overwritten. Nothing is written outside these folders.
//
// Several Milli processes (the server, the tray, `milli config`) can use the files at the
// same time: writes replace a file in one step, and parsed settings are re-read whenever
// the file changes on disk.
package settings

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/pelletier/go-toml/v2"

	"milli/internal/api"
	"milli/internal/fsutil"
	"milli/internal/tomldoc"
)

const (
	configFile   = "config.toml"
	tokenFile    = "token"
	settingsFile = "settings.toml"
	stateFile    = "state.toml"
)

// DefaultDir returns Milli's config folder: ~/.config/milli (or $XDG_CONFIG_HOME/milli).
func DefaultDir() (string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return "", fmt.Errorf("locate user config dir: %w", err)
	}
	return filepath.Join(base, "milli"), nil
}

// DefaultStateDir returns the folder of what Milli remembers (not settings, so not for
// syncing with dotfiles): ~/.local/state/milli (or $XDG_STATE_HOME/milli).
func DefaultStateDir() (string, error) {
	base := os.Getenv("XDG_STATE_HOME")
	if !filepath.IsAbs(base) { // unset or relative: the XDG default
		home, err := os.UserHomeDir()
		if err != nil {
			return "", fmt.Errorf("find the state folder: %w", err)
		}
		base = filepath.Join(home, ".local", "state")
	}
	return filepath.Join(base, "milli"), nil
}

// Store reads and writes the files in the config folder (settings and setup) and the
// state folder (what Milli remembers: state.toml, session.toml, folders/). It is safe for
// concurrent use.
type Store struct {
	dir          string
	stateDir     string
	langDefaults map[string]string // language id → default flags, for missing settings

	// One lock per file: writing one (with fsync, slow on a slow disk) never holds up
	// reading another; the session check reads login.toml for every request.
	settingsMu, configMu, loginMu, sessionMu, stateMu, tokenMu sync.Mutex

	settings cached[api.Settings]
	config   cached[Config]
	login    cached[Login]

	tokMu    sync.Mutex
	tokCache string
	tokStamp stamp
}

// NewStore opens the config folder dir and the state folder stateDir, creating them if
// needed, and moves what an older Milli kept in the config folder to the state folder.
// langDefaults maps language ids to their default flags and fills in missing language
// settings.
func NewStore(dir, stateDir string, langDefaults map[string]string) (*Store, error) {
	for _, d := range []string{dir, stateDir} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			return nil, fmt.Errorf("create %s: %w", d, err)
		}
	}
	s := &Store{dir: dir, stateDir: stateDir, langDefaults: langDefaults}
	s.moveLegacy()
	s.upgradeLayout()
	return s, nil
}

// Dir returns the config folder.
func (s *Store) Dir() string { return s.dir }

// StateDir returns the state folder.
func (s *Store) StateDir() string { return s.stateDir }

// inStateDir: the files of what Milli remembers live in the state folder.
func inStateDir(name string) bool {
	return name == stateFile || name == sessionFile || name == foldersDir || filepath.Dir(name) == foldersDir
}

func (s *Store) path(name string) string {
	if inStateDir(name) {
		return filepath.Join(s.stateDir, name)
	}
	return filepath.Join(s.dir, name)
}

// stamp identifies a version of a file on disk: a file replaced or edited gets a new one.
type stamp struct {
	mtime time.Time
	size  int64
	inode uint64
}

func stampOf(info fs.FileInfo) stamp {
	st := stamp{mtime: info.ModTime(), size: info.Size()}
	if sys, ok := info.Sys().(*syscall.Stat_t); ok {
		st.inode = sys.Ino
	}
	return st
}

// cached is a file's parsed content, valid while the file keeps the same stamp.
type cached[T any] struct {
	stamp stamp
	value T
	ok    bool
}

func (c *cached[T]) get(st stamp) (T, bool) {
	if c.ok && c.stamp == st {
		return c.value, true
	}
	var zero T
	return zero, false
}

func (c *cached[T]) set(st stamp, v T) { *c = cached[T]{stamp: st, value: v, ok: true} }

// readFile reads a file and its stamp from one open file (so they always match). A
// missing file returns a nil error and exists false.
func (s *Store) readFile(name string) (data []byte, st stamp, exists bool, err error) {
	f, err := os.Open(s.path(name))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, stamp{}, false, nil
	}
	if err != nil {
		return nil, stamp{}, false, fmt.Errorf("read %s: %w", name, err)
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, stamp{}, false, fmt.Errorf("read %s: %w", name, err)
	}
	data, err = io.ReadAll(f)
	if err != nil {
		return nil, stamp{}, false, fmt.Errorf("read %s: %w", name, err)
	}
	return data, stampOf(info), true, nil
}

// statFile returns a file's stamp without reading it (exists false when it's missing).
func (s *Store) statFile(name string) (stamp, bool) {
	info, err := os.Stat(s.path(name))
	if err != nil {
		return stamp{}, false
	}
	return stampOf(info), true
}

// formats are the format numbers of the files that carry one (tomldoc): what this Milli
// writes. Bump one for any key added, renamed or changed in type (TestFormatKeys says so).
// (A folder's file, folders/<hash>.toml, is under foldersDir.)
var formats = map[string]int{settingsFile: 2, stateFile: 5, foldersDir: 2}

// migrations upgrade a file by one format each.
var migrations = map[string][]tomldoc.Migration{
	settingsFile: {
		// 1 → 2: terminal.mode went (upgradeLayout takes it): a terminal is where its tab is.
		func(map[string]any) {},
	},
	stateFile: {
		// 1 → 2: the folders' parts (recent files, open folders and files) moved to folders/;
		// moveLegacy takes them from the format 1 file, which was in the config folder.
		func(map[string]any) {},
		// 2 → 3: one timer, a stopwatch or a countdown, became a stopwatch and a timer.
		splitTimer,
		// 3 → 4: the layout was added.
		func(map[string]any) {},
		// 4 → 5: the older fields of the layout went into it.
		foldLayout,
	},
	foldersDir: {
		// 1 → 2: which pane shows which file was added.
		func(map[string]any) {},
	},
}

// splitTimer gives the time of format 2's one timer to the one of the two that it was.
func splitTimer(keys map[string]any) {
	t, ok := keys["timer"].(map[string]any)
	if !ok {
		return
	}
	shown := "stopwatch"
	if t["mode"] == "countdown" {
		shown = "timer"
	}
	t["shown"] = shown
	for old, now := range map[string]string{"elapsed": shown, "duration": "length"} {
		if v, ok := t[old]; ok {
			t[now] = v
		}
	}
}

// kindOf is the name a file goes by in formats, migrations and headers: a folder's file
// goes by foldersDir.
func kindOf(name string) string {
	if filepath.Dir(name) == foldersDir {
		return foldersDir
	}
	return name
}

// decode parses TOML over v. A mistake is reported with the file, line and column.
func (s *Store) decode(name string, data []byte, v any) error {
	return s.decodeError(name, data, toml.Unmarshal(data, v))
}

// readDoc parses a file that has a format number over v (holding the defaults), leniently:
// a bad value keeps its default (named in the Doc). Only a syntax error fails it.
func (s *Store) readDoc(name string, v any) (tomldoc.Doc, error) {
	data, _, exists, err := s.readFile(name)
	if err != nil || !exists {
		return tomldoc.Doc{Format: formats[kindOf(name)]}, err
	}
	doc, err := tomldoc.Read(data, v, migrations[kindOf(name)])
	return doc, s.decodeError(name, data, err)
}

// decodeError reports a parse mistake with the file, line and column.
func (s *Store) decodeError(name string, data []byte, err error) error {
	if err == nil {
		return nil
	}
	where := s.shownPath(name)
	var de *toml.DecodeError
	if errors.As(err, &de) {
		line, col := de.Position()
		return fmt.Errorf("%s, line %d column %d: %s%s", where, line, col, strings.TrimPrefix(de.Error(), "toml: "), quoteHint(data, line))
	}
	return fmt.Errorf("%s: %s", where, strings.TrimPrefix(err.Error(), "toml: "))
}

// read decodes a file over v (a missing file leaves v as it is) and returns its stamp.
func (s *Store) read(name string, v any) (stamp, error) {
	data, st, exists, err := s.readFile(name)
	if err != nil || !exists {
		return stamp{}, err
	}
	return st, s.decode(name, data, v)
}

// headers start each file: what it is and how it's changed (Milli rewrites the files,
// so these are the only comments that stay).
var headers = map[string]string{
	configFile: "# Milli's server: where it listens and how it's reached.\n" +
		"# Change it with `milli setup` or `milli config set <setting> <value>` (they restart\n" +
		"# Milli), or here, then restart Milli yourself.\n",
	settingsFile: "# Milli settings. Change them in Settings (Ctrl+,) or here: Milli picks\n" +
		"# up changes when the page is reloaded. Milli rewrites this file when a setting\n" +
		"# changes, so comments of your own aren't kept.\n" +
		"# Copy it to another computer to set Milli up the same way there.\n",
	loginFile: "# Milli's sign-in: the password's hash.\n" +
		"# Change it with `milli password set`; keep this file private.\n",
	sessionFile: "# The browser signed in to Milli. Milli rewrites this file;\n" +
		"# `milli signout` signs it out.\n",
	stateFile: "# What Milli remembers between sessions: the last folder, panel sizes, the timer.\n" +
		"# Milli rewrites this file as you work; settings are in settings.toml.\n",
	foldersDir: "# What Milli remembers of one folder: its recent files, the folders open in Files,\n" +
		"# the files open in tabs and each one's Input (STDIN) text. Milli rewrites this file.\n",
}

// write saves v as a file's TOML, after the file's header, and returns what was written
// and the file's new stamp. A link (to a dotfiles folder) stays one.
func (s *Store) write(name string, v any) ([]byte, stamp, error) {
	data, err := toml.Marshal(v)
	if err != nil {
		return nil, stamp{}, fmt.Errorf("encode %s: %w", name, err)
	}
	header := headers[kindOf(name)] + "\n"
	if n := formats[kindOf(name)]; n > 0 {
		header += tomldoc.FormatLine(n) + "\n"
	}
	data = append([]byte(header), data...)
	if err := fsutil.WriteThrough(s.path(name), data, 0o600); err != nil {
		return nil, stamp{}, fmt.Errorf("write %s: %w", name, err)
	}
	st, _ := s.statFile(name)
	return data, st, nil
}

// fileVersion names a version of a file's content; "none" for a missing file.
func fileVersion(data []byte, exists bool) string {
	if !exists {
		return "none"
	}
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:8])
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

func clamp(v, lo, hi int) int { return max(lo, min(v, hi)) }
