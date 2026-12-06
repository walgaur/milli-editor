package settings

import (
	"errors"
	"fmt"
	"path"
	"regexp"
	"slices"
	"strings"

	"milli/internal/api"
)

// Bounds and choices for settings values.
const (
	MinFontSize      = 8
	MaxFontSize      = 32
	DefaultFontSize  = 14 // the editor's and the terminal's, each set on its own
	MinMemoryLimitMB = 16
	MaxMemoryLimitMB = 1 << 20
	MinOutputLimitMB = 1
	MaxOutputLimitMB = 1024
)

// Keybinding limits: ids are identifiers, combos are short strings.
const (
	maxKeybindings     = 200
	maxKeybindingIDLen = 64
	maxKeyComboLen     = 64
)

var keybindingID = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9]*$`)

// colorThemeID: color theme ids are lowercase slugs (the frontend owns each engine's catalog
// and falls back to "default" for an id it doesn't know).
var colorThemeID = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)

// fontFamilyPattern: font family names are used inside CSS strings, so quotes, backslashes,
// semicolons, braces and angle brackets are never allowed.
var fontFamilyPattern = regexp.MustCompile(`^[\p{L}\p{N} ._\-+&'()!,]{0,100}$`)

// ErrInvalid marks a settings document that failed validation.
var ErrInvalid = errors.New("invalid settings")

var (
	themes   = []string{"light", "dark"}
	tabSizes = []int{2, 4, 8}
	// Engines are the editor implementations the frontend can load.
	engines = []string{"monaco", "codemirror", "ace", "prism"}
	// renamedEngines maps old engine ids to their replacements.
	renamedEngines = map[string]string{"codejar": "prism"}

	terminalModes   = []string{"dropdown", "panel"}
	terminalCursors = []string{"block", "bar", "underline"}
	// TerminalThemes are the terminal's colour themes: "editor" matches the editor.
	TerminalThemes = []string{"editor", "one-dark", "dracula", "solarized-dark", "solarized-light", "gruvbox-dark", "nord", "tokyo-night", "github-light"}
)

// Terminal scrollback bounds (lines).
const (
	MinScrollback = 500
	MaxScrollback = 100000
)

// DefaultTerminal is the terminal's default settings.
func DefaultTerminal() api.TerminalSettings {
	return api.TerminalSettings{
		Enabled:     true,
		Mode:        "panel", // docked below the editor; the drop-down is one click away
		FontSize:    DefaultFontSize,
		ColorTheme:  "editor",
		CursorStyle: "block",
		CursorBlink: true,
		Scrollback:  5000,
	}
}

// Defaults returns the default settings document.
func Defaults(langDefaults map[string]string) api.Settings {
	langs := make(map[string]api.LanguageSettings, len(langDefaults))
	for id, flags := range langDefaults {
		langs[id] = api.LanguageSettings{Flags: flags}
	}
	return api.Settings{
		Editor: api.EditorSettings{
			FontSize:    DefaultFontSize,
			Theme:       "dark",
			ColorThemes: map[string]string{},
			WordWrap:    false,
			TabSize:     4,
			Engine:      "monaco",
			// Shown unless turned off; settings files without the field keep this default.
			ShowSystemUsage: true,
			GitChanges:      true,
			Accent:          DefaultAccent,
			StatusBarHidden: []string{},
		},
		Languages: langs,
		Limits: api.LimitSettings{
			MemoryLimitMB: 1024,
			OutputLimitMB: 2,
		},
		Terminal:    DefaultTerminal(),
		Keybindings: map[string]string{},
	}
}

// DefaultAccent is the accent colour until the user picks one: a soft periwinkle.
const DefaultAccent = "#7c8cff"

// statusItemPattern: status bar item ids are short lowercase words ("font-size").
var statusItemPattern = regexp.MustCompile(`^[a-z][a-z-]{0,31}$`)

// maxStatusHidden bounds the list of hidden status bar items.
const maxStatusHidden = 32

// accentPattern: the accent is a #rrggbb colour.
var accentPattern = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

// Validate rejects out-of-range values in a settings document submitted by a client.
func Validate(s api.Settings) error {
	var errs []error
	if s.Editor.FontSize < MinFontSize || s.Editor.FontSize > MaxFontSize {
		errs = append(errs, fmt.Errorf("editor.fontSize must be between %d and %d", MinFontSize, MaxFontSize))
	}
	if !slices.Contains(themes, s.Editor.Theme) {
		errs = append(errs, fmt.Errorf("editor.theme must be one of %v", themes))
	}
	for engine, id := range s.Editor.ColorThemes {
		if !slices.Contains(engines, engine) {
			errs = append(errs, fmt.Errorf("editor.colorThemes: unknown engine %q", engine))
		}
		if !colorThemeID.MatchString(id) {
			errs = append(errs, fmt.Errorf("editor.colorThemes.%s: invalid theme id %q", engine, id))
		}
	}
	if !slices.Contains(tabSizes, s.Editor.TabSize) {
		errs = append(errs, fmt.Errorf("editor.tabSize must be one of %v", tabSizes))
	}
	if !accentPattern.MatchString(s.Editor.Accent) {
		errs = append(errs, fmt.Errorf("editor.accent must be a #rrggbb colour"))
	}
	if !fontFamilyPattern.MatchString(s.Editor.UIFont) {
		errs = append(errs, fmt.Errorf("editor.uiFont: invalid font name"))
	}
	if len(s.Editor.StatusBarHidden) > maxStatusHidden {
		errs = append(errs, fmt.Errorf("editor.statusBarHidden: at most %d items", maxStatusHidden))
	}
	for _, id := range s.Editor.StatusBarHidden {
		if !statusItemPattern.MatchString(id) {
			errs = append(errs, fmt.Errorf("editor.statusBarHidden: invalid item %q", id))
		}
	}
	if !slices.Contains(engines, s.Editor.Engine) {
		errs = append(errs, fmt.Errorf("editor.engine must be one of %v", engines))
	}
	if s.Limits.MemoryLimitMB < MinMemoryLimitMB || s.Limits.MemoryLimitMB > MaxMemoryLimitMB {
		errs = append(errs, fmt.Errorf("limits.memoryLimitMB must be between %d and %d", MinMemoryLimitMB, MaxMemoryLimitMB))
	}
	if s.Limits.OutputLimitMB < MinOutputLimitMB || s.Limits.OutputLimitMB > MaxOutputLimitMB {
		errs = append(errs, fmt.Errorf("limits.outputLimitMB must be between %d and %d", MinOutputLimitMB, MaxOutputLimitMB))
	}
	if !fontFamilyPattern.MatchString(s.Editor.FontFamily) {
		errs = append(errs, fmt.Errorf("editor.fontFamily %q is not a valid font family name", s.Editor.FontFamily))
	}
	errs = append(errs, validateTerminal(s.Terminal)...)
	for id, ls := range s.Languages {
		if err := checkToolPath(ls.Path); err != nil {
			errs = append(errs, fmt.Errorf("languages.%s.path: %w", id, err))
		}
		if err := checkToolPath(ls.Program); err != nil {
			errs = append(errs, fmt.Errorf("languages.%s.program: %w", id, err))
		}
		if len(ls.Paths) > MaxToolPaths {
			errs = append(errs, fmt.Errorf("languages.%s.paths: at most %d", id, MaxToolPaths))
		}
		for i, p := range ls.Paths {
			if p == "" {
				errs = append(errs, fmt.Errorf("languages.%s.paths[%d]: empty", id, i))
			} else if err := checkToolPath(p); err != nil {
				errs = append(errs, fmt.Errorf("languages.%s.paths[%d]: %w", id, i, err))
			}
		}
		if len(ls.Skip) > MaxToolPaths {
			errs = append(errs, fmt.Errorf("languages.%s.skip: at most %d", id, MaxToolPaths))
		}
		for i, p := range ls.Skip {
			if err := checkFolder(p); err != nil {
				errs = append(errs, fmt.Errorf("languages.%s.skip[%d]: %w", id, i, err))
			}
		}
	}
	if len(s.Keybindings) > maxKeybindings {
		errs = append(errs, fmt.Errorf("at most %d keybindings", maxKeybindings))
	}
	for id, combo := range s.Keybindings {
		if len(id) > maxKeybindingIDLen || !keybindingID.MatchString(id) {
			errs = append(errs, fmt.Errorf("keybindings: invalid action id %q", id))
		}
		if len(combo) > maxKeyComboLen {
			errs = append(errs, fmt.Errorf("keybindings.%s: combo too long", id))
		}
	}
	if err := errors.Join(errs...); err != nil {
		return fmt.Errorf("%w: %w", ErrInvalid, err)
	}
	return nil
}

// Normalize repairs a settings document loaded from disk (which may be hand-edited or
// from an older version): invalid values fall back to defaults and every known language
// gets an entry. Unknown language entries are kept, so removing a definition loses nothing.
func Normalize(s api.Settings, langDefaults map[string]string) api.Settings {
	def := Defaults(langDefaults)
	if s.Editor.FontSize < MinFontSize || s.Editor.FontSize > MaxFontSize {
		s.Editor.FontSize = def.Editor.FontSize
	}
	if !slices.Contains(themes, s.Editor.Theme) {
		s.Editor.Theme = def.Editor.Theme
	}
	colorThemes := make(map[string]string, len(s.Editor.ColorThemes))
	for engine, id := range s.Editor.ColorThemes {
		if slices.Contains(engines, engine) && colorThemeID.MatchString(id) {
			colorThemes[engine] = id
		}
	}
	s.Editor.ColorThemes = colorThemes
	if !slices.Contains(tabSizes, s.Editor.TabSize) {
		s.Editor.TabSize = def.Editor.TabSize
	}
	if !fontFamilyPattern.MatchString(s.Editor.FontFamily) {
		s.Editor.FontFamily = ""
	}
	if !accentPattern.MatchString(s.Editor.Accent) {
		s.Editor.Accent = def.Editor.Accent
	}
	s.Editor.Accent = strings.ToLower(s.Editor.Accent)
	if !fontFamilyPattern.MatchString(s.Editor.UIFont) {
		s.Editor.UIFont = ""
	}
	hidden := []string{}
	for _, id := range s.Editor.StatusBarHidden {
		if statusItemPattern.MatchString(id) && !slices.Contains(hidden, id) && len(hidden) < maxStatusHidden {
			hidden = append(hidden, id)
		}
	}
	s.Editor.StatusBarHidden = hidden
	if renamed, ok := renamedEngines[s.Editor.Engine]; ok {
		s.Editor.Engine = renamed
	}
	if !slices.Contains(engines, s.Editor.Engine) {
		s.Editor.Engine = def.Editor.Engine
	}
	if s.Limits.MemoryLimitMB < MinMemoryLimitMB || s.Limits.MemoryLimitMB > MaxMemoryLimitMB {
		s.Limits.MemoryLimitMB = def.Limits.MemoryLimitMB
	}
	if s.Limits.OutputLimitMB < MinOutputLimitMB || s.Limits.OutputLimitMB > MaxOutputLimitMB {
		s.Limits.OutputLimitMB = def.Limits.OutputLimitMB
	}
	langs := make(map[string]api.LanguageSettings, len(def.Languages)+len(s.Languages))
	for id, ls := range def.Languages {
		langs[id] = ls
	}
	for id, ls := range s.Languages {
		langs[id] = normalizeLanguage(ls)
	}
	s.Languages = langs
	if s.Keybindings == nil {
		s.Keybindings = map[string]string{}
	}
	s.Terminal = normalizeTerminal(s.Terminal, s.Editor.FontSize)
	return s
}

func validateTerminal(t api.TerminalSettings) []error {
	var errs []error
	if !slices.Contains(terminalModes, t.Mode) {
		errs = append(errs, fmt.Errorf("terminal.mode must be one of %v", terminalModes))
	}
	// 0 is still accepted from older versions ("same as the editor"); Normalize replaces it.
	if t.FontSize != 0 && (t.FontSize < MinFontSize || t.FontSize > MaxFontSize) {
		errs = append(errs, fmt.Errorf("terminal.fontSize must be between %d and %d", MinFontSize, MaxFontSize))
	}
	if !fontFamilyPattern.MatchString(t.FontFamily) {
		errs = append(errs, fmt.Errorf("terminal.fontFamily %q is not a valid font family name", t.FontFamily))
	}
	if !slices.Contains(TerminalThemes, t.ColorTheme) {
		errs = append(errs, fmt.Errorf("terminal.colorTheme must be one of %v", TerminalThemes))
	}
	if !slices.Contains(terminalCursors, t.CursorStyle) {
		errs = append(errs, fmt.Errorf("terminal.cursorStyle must be one of %v", terminalCursors))
	}
	if t.Scrollback < MinScrollback || t.Scrollback > MaxScrollback {
		errs = append(errs, fmt.Errorf("terminal.scrollback must be between %d and %d", MinScrollback, MaxScrollback))
	}
	if len(t.Shell) > maxToolPathLen || strings.ContainsAny(t.Shell, "\x00\n\r") {
		errs = append(errs, errors.New("terminal.shell must be a single line"))
	}
	return errs
}

// normalizeTerminal puts invalid terminal settings back to their defaults. A settings
// file from before the terminal has none: every field is then the default.
//
// The terminal's font size is its own. Older versions had 0, "same as the editor"; such a
// terminal keeps the size it showed (the editor's) and from then on changes on its own.
func normalizeTerminal(t api.TerminalSettings, editorFontSize int) api.TerminalSettings {
	def := DefaultTerminal()
	if t == (api.TerminalSettings{}) {
		def.FontSize = editorFontSize
		return def
	}
	if t.FontSize == 0 {
		t.FontSize = editorFontSize
	}
	if !slices.Contains(terminalModes, t.Mode) {
		t.Mode = def.Mode
	}
	if t.FontSize < MinFontSize || t.FontSize > MaxFontSize {
		t.FontSize = def.FontSize
	}
	if !fontFamilyPattern.MatchString(t.FontFamily) {
		t.FontFamily = ""
	}
	if !slices.Contains(TerminalThemes, t.ColorTheme) {
		t.ColorTheme = def.ColorTheme
	}
	if !slices.Contains(terminalCursors, t.CursorStyle) {
		t.CursorStyle = def.CursorStyle
	}
	if t.Scrollback < MinScrollback || t.Scrollback > MaxScrollback {
		t.Scrollback = def.Scrollback
	}
	t.Shell = strings.TrimSpace(t.Shell)
	if len(t.Shell) > maxToolPathLen || strings.ContainsAny(t.Shell, "\x00\n\r") {
		t.Shell = ""
	}
	return t
}

const maxToolPathLen = 4096

// checkFolder checks a folder or pattern to skip: "/opt/python", "~/.local/share/uv",
// "*/uv/*", "uv" ("*" within a name, "**" any folders; without a leading / it matches at
// any depth).
func checkFolder(p string) error {
	switch {
	case p == "":
		return errors.New("empty")
	case len(p) > maxToolPathLen:
		return errors.New("too long")
	case strings.ContainsAny(p, "\x00\n\r"):
		return errors.New("must be a single line")
	case strings.Trim(p, "/*~") == "":
		return errors.New("would skip everything")
	}
	for name := range strings.SplitSeq(p, "/") {
		if _, err := path.Match(name, ""); err != nil {
			return fmt.Errorf("bad pattern %q", name)
		}
	}
	return nil
}

// MaxToolPaths is how many compilers or interpreters can be added (or folders skipped) per language.
const MaxToolPaths = 16

// normalizeLanguage cleans a language's paths and moves an older single path into the
// added paths, pinned (it was chosen on purpose, so runs keep using it).
func normalizeLanguage(ls api.LanguageSettings) api.LanguageSettings {
	var paths []string
	for _, p := range ls.Paths {
		p = strings.TrimSpace(p)
		if p != "" && checkToolPath(p) == nil && !slices.Contains(paths, p) && len(paths) < MaxToolPaths {
			paths = append(paths, p)
		}
	}
	if old := strings.TrimSpace(ls.Path); old != "" && checkToolPath(old) == nil {
		if !slices.Contains(paths, old) && len(paths) < MaxToolPaths {
			paths = append(paths, old)
		}
		if ls.Program == "" {
			ls.Program = old
		}
	}
	ls.Paths, ls.Path = paths, ""
	var skip []string
	for _, p := range ls.Skip {
		p = strings.TrimSpace(p)
		if len(p) > 1 {
			p = strings.TrimRight(p, "/")
		}
		if checkFolder(p) == nil && !slices.Contains(skip, p) && len(skip) < MaxToolPaths {
			skip = append(skip, p)
		}
	}
	ls.Skip = skip
	ls.Program = strings.TrimSpace(ls.Program)
	if checkToolPath(ls.Program) != nil {
		ls.Program = ""
	}
	return ls
}

// checkToolPath accepts "" (find the usual program), a program name on PATH ("python3.12"),
// or a full path ("/opt/jdk/bin/java", "~/venvs/ml/bin/python"). Relative paths are refused:
// they would depend on the folder milli was started from.
func checkToolPath(p string) error {
	switch {
	case p == "":
		return nil
	case len(p) > maxToolPathLen:
		return errors.New("too long")
	case strings.ContainsAny(p, "\x00\n\r"):
		return errors.New("must be a single line")
	case strings.TrimSpace(p) != p:
		return errors.New("has spaces at the start or end")
	case strings.Contains(p, "/") && !strings.HasPrefix(p, "/") && !strings.HasPrefix(p, "~/"):
		return errors.New("must be a program name (python3) or a full path (/usr/bin/python3, ~/bin/python)")
	}
	return nil
}
