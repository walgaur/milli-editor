package settings

import (
	"errors"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"

	"milli/internal/api"
)

// Range is an inclusive range of whole numbers.
type Range struct {
	Min int `json:"min"`
	Max int `json:"max"`
}

func (r Range) contains(v int) bool { return v >= r.Min && v <= r.Max }
func (r Range) clamp(v int) int     { return min(max(v, r.Min), r.Max) }

// RuleSet holds the limits and choices of every setting.
type RuleSet struct {
	FontSize      Range    `json:"fontSize"`   // the editor's and the terminal's
	UIFontSize    Range    `json:"uiFontSize"` // the app's own text
	TabSizes      []int    `json:"tabSizes"`
	Themes        []string `json:"themes"`
	Engines       []string `json:"engines"`
	AutoSaves     []string `json:"autoSaves"`
	AutoSaveDelay Range    `json:"autoSaveDelay"` // milliseconds
	ColorThemeID  string   `json:"colorThemeId"`  // pattern of a colour theme id
	FontFamily    string   `json:"fontFamily"`    // pattern of a font name (used inside CSS strings)
	Accent        string   `json:"accent"`        // pattern of the accent colour
	StatusItemID  string   `json:"statusItemId"`  // pattern of a status bar item id
	MaxStatusHide int      `json:"maxStatusHidden"`
	MemoryLimitMB Range    `json:"memoryLimitMB"`
	OutputLimitMB Range    `json:"outputLimitMB"`
	SignOutAfter  Range    `json:"signOutAfter"` // minutes without use (with a password)

	TerminalModes   []string `json:"terminalModes"`
	TerminalCursors []string `json:"terminalCursors"`
	TerminalThemes  []string `json:"terminalThemes"` // "editor" matches the editor's colours
	Scrollback      Range    `json:"scrollback"`
	MaxShellLength  int      `json:"maxShellLength"`

	MaxToolPaths  int `json:"maxToolPaths"`  // programs added, and folders skipped, per language
	MaxPathLength int `json:"maxPathLength"` // a program's path or a folder to skip

	MaxKeybindings    int    `json:"maxKeybindings"`
	KeybindingID      string `json:"keybindingId"` // pattern of an action id
	MaxKeyComboLength int    `json:"maxKeyComboLength"`
}

// Rules are the single source of truth for what each setting accepts. Validate and
// Normalize work from them, and the page gets the same values (and the defaults) through
// web/src/state/settingsRules.gen.ts, which TestRulesFile writes and keeps up to date.
var Rules = RuleSet{
	FontSize:      Range{8, 32},
	UIFontSize:    Range{9, 28},
	TabSizes:      []int{2, 4, 8},
	Themes:        []string{"light", "dark"},
	Engines:       []string{"monaco", "codemirror", "ace", "prism"},
	AutoSaves:     []string{"off", "delay", "focus"},
	AutoSaveDelay: Range{100, 10000},
	ColorThemeID:  `^[a-z0-9][a-z0-9_-]{0,63}$`,
	FontFamily:    `^[\p{L}\p{N} ._\-+&'()!,]{0,100}$`,
	Accent:        `^#[0-9a-fA-F]{6}$`,
	StatusItemID:  `^[a-z][a-z-]{0,31}$`,
	MaxStatusHide: 32,
	MemoryLimitMB: Range{16, 1 << 20},
	OutputLimitMB: Range{1, 1024},
	SignOutAfter:  Range{5, 1440},

	TerminalModes:   []string{"dropdown", "panel"},
	TerminalCursors: []string{"block", "bar", "underline"},
	TerminalThemes:  []string{"editor", "one-dark", "dracula", "solarized-dark", "solarized-light", "gruvbox-dark", "nord", "tokyo-night", "github-light"},
	Scrollback:      Range{500, 100000},
	MaxShellLength:  4096,

	MaxToolPaths:  16,
	MaxPathLength: 4096,

	MaxKeybindings:    200,
	KeybindingID:      `^[A-Za-z][A-Za-z0-9]{0,63}$`,
	MaxKeyComboLength: 64,
}

var (
	colorThemeID = regexp.MustCompile(Rules.ColorThemeID)
	fontFamily   = regexp.MustCompile(Rules.FontFamily)
	accentColour = regexp.MustCompile(Rules.Accent)
	statusItemID = regexp.MustCompile(Rules.StatusItemID)
	keybindingID = regexp.MustCompile(Rules.KeybindingID)
)

// Defaults of settings that aren't simply the zero value.
const (
	defaultFontSize   = 14        // the editor's and the terminal's
	defaultUIFontSize = 13        // the app's own text: what the UI is drawn at
	defaultAccent     = "#7c8cff" // a soft periwinkle
	defaultMemoryMB   = 1024
	defaultOutputMB   = 2
	defaultScrollback = 5000
	// DefaultAutoSaveDelay is how long after the last change a file is saved (milliseconds).
	DefaultAutoSaveDelay = 1000
	// DefaultSignOutAfter is how many minutes without use sign a browser out (with a password).
	DefaultSignOutAfter = 30
)

// ErrInvalid marks a settings document that failed validation.
var ErrInvalid = errors.New("invalid settings")

// DefaultTerminal is the terminal's default settings.
func DefaultTerminal() api.TerminalSettings {
	return api.TerminalSettings{
		Enabled:     true,
		Mode:        "panel", // docked below the editor; the drop-down is one click away
		FontSize:    defaultFontSize,
		ColorTheme:  "editor",
		CursorStyle: "block",
		CursorBlink: true,
		Scrollback:  defaultScrollback,
	}
}

// Defaults returns the default settings document. langDefaults maps each language id to
// its default compiler flags.
func Defaults(langDefaults map[string]string) api.Settings {
	langs := make(map[string]api.LanguageSettings, len(langDefaults))
	for id, flags := range langDefaults {
		langs[id] = api.LanguageSettings{Flags: flags}
	}
	return api.Settings{
		Editor: api.EditorSettings{
			FontSize:        defaultFontSize,
			UIFontSize:      defaultUIFontSize,
			Theme:           "dark",
			ColorThemes:     map[string]string{},
			TabSize:         4,
			Engine:          "monaco",
			ShowSystemUsage: true,
			GitChanges:      true,
			Accent:          defaultAccent,
			StatusBarHidden: []string{},
			AutoSave:        "delay", // a sign-out (which clears the page) or a closed tab loses nothing
			AutoSaveDelay:   DefaultAutoSaveDelay,
		},
		Languages: langs,
		Limits:    api.LimitSettings{MemoryLimitMB: defaultMemoryMB, OutputLimitMB: defaultOutputMB},
		Terminal:  DefaultTerminal(),
		Access:    api.AccessSettings{SignOutAfter: DefaultSignOutAfter},
		// Keybindings holds only the shortcuts the user changed; the defaults live with the
		// action list in the page.
		Keybindings: map[string]string{},
	}
}

// A rule checks one part of the settings (validate, for a page's save) and puts it right
// (repair, for a file that may have been edited by hand). Repair must leave something
// validate accepts.
type rule struct {
	validate func(s *api.Settings) error
	repair   func(s, def *api.Settings)
}

// number: a whole number in a range; out of range is clamped.
func number(name string, r Range, field func(*api.Settings) *int) rule {
	return rule{
		validate: func(s *api.Settings) error {
			if !r.contains(*field(s)) {
				return fmt.Errorf("%s must be between %d and %d", name, r.Min, r.Max)
			}
			return nil
		},
		repair: func(s, _ *api.Settings) { *field(s) = r.clamp(*field(s)) },
	}
}

// choice: one of a list; anything else becomes the default.
func choice[T comparable](name string, values []T, field func(*api.Settings) *T) rule {
	return rule{
		validate: func(s *api.Settings) error {
			if !slices.Contains(values, *field(s)) {
				return fmt.Errorf("%s must be one of %v", name, values)
			}
			return nil
		},
		repair: func(s, def *api.Settings) {
			if !slices.Contains(values, *field(s)) {
				*field(s) = *field(def)
			}
		},
	}
}

// text: text matching a pattern; anything else becomes the default.
func text(name string, re *regexp.Regexp, field func(*api.Settings) *string) rule {
	return rule{
		validate: func(s *api.Settings) error {
			if !re.MatchString(*field(s)) {
				return fmt.Errorf("%s: %q isn't allowed", name, *field(s))
			}
			return nil
		},
		repair: func(s, def *api.Settings) {
			if !re.MatchString(*field(s)) {
				*field(s) = *field(def)
			}
		},
	}
}

// rules lists every setting once.
var rules = []rule{
	number("editor.fontSize", Rules.FontSize, func(s *api.Settings) *int { return &s.Editor.FontSize }),
	choice("editor.theme", Rules.Themes, func(s *api.Settings) *string { return &s.Editor.Theme }),
	choice("editor.tabSize", Rules.TabSizes, func(s *api.Settings) *int { return &s.Editor.TabSize }),
	choice("editor.engine", Rules.Engines, func(s *api.Settings) *string { return &s.Editor.Engine }),
	choice("editor.autoSave", Rules.AutoSaves, func(s *api.Settings) *string { return &s.Editor.AutoSave }),
	number("editor.autoSaveDelay", Rules.AutoSaveDelay, func(s *api.Settings) *int { return &s.Editor.AutoSaveDelay }),
	text("editor.fontFamily", fontFamily, func(s *api.Settings) *string { return &s.Editor.FontFamily }),
	text("editor.uiFont", fontFamily, func(s *api.Settings) *string { return &s.Editor.UIFont }),
	number("editor.uiFontSize", Rules.UIFontSize, func(s *api.Settings) *int { return &s.Editor.UIFontSize }),
	text("editor.accent", accentColour, func(s *api.Settings) *string { return &s.Editor.Accent }),
	{ // stored in lower case
		validate: func(*api.Settings) error { return nil },
		repair:   func(s, _ *api.Settings) { s.Editor.Accent = strings.ToLower(s.Editor.Accent) },
	},
	colorThemesRule,
	statusBarRule,
	number("limits.memoryLimitMB", Rules.MemoryLimitMB, func(s *api.Settings) *int { return &s.Limits.MemoryLimitMB }),
	number("limits.outputLimitMB", Rules.OutputLimitMB, func(s *api.Settings) *int { return &s.Limits.OutputLimitMB }),
	number("access.signOutAfter", Rules.SignOutAfter, func(s *api.Settings) *int { return &s.Access.SignOutAfter }),
	choice("terminal.mode", Rules.TerminalModes, func(s *api.Settings) *string { return &s.Terminal.Mode }),
	number("terminal.fontSize", Rules.FontSize, func(s *api.Settings) *int { return &s.Terminal.FontSize }),
	text("terminal.fontFamily", fontFamily, func(s *api.Settings) *string { return &s.Terminal.FontFamily }),
	choice("terminal.colorTheme", Rules.TerminalThemes, func(s *api.Settings) *string { return &s.Terminal.ColorTheme }),
	choice("terminal.cursorStyle", Rules.TerminalCursors, func(s *api.Settings) *string { return &s.Terminal.CursorStyle }),
	number("terminal.scrollback", Rules.Scrollback, func(s *api.Settings) *int { return &s.Terminal.Scrollback }),
	shellRule,
	languagesRule,
	keybindingsRule,
}

// colorThemesRule: the colour theme picked per engine (engine id → theme id). The page
// owns each engine's catalog and falls back to "default" for an id it doesn't know.
var colorThemesRule = rule{
	validate: func(s *api.Settings) error {
		var errs []error
		for engine, id := range s.Editor.ColorThemes {
			if !slices.Contains(Rules.Engines, engine) || !colorThemeID.MatchString(id) {
				errs = append(errs, fmt.Errorf("editor.colorThemes: %q = %q isn't allowed", engine, id))
			}
		}
		return errors.Join(errs...)
	},
	repair: func(s, _ *api.Settings) {
		kept := map[string]string{}
		for engine, id := range s.Editor.ColorThemes {
			if slices.Contains(Rules.Engines, engine) && colorThemeID.MatchString(id) {
				kept[engine] = id
			}
		}
		s.Editor.ColorThemes = kept
	},
}

// statusBarRule: the status bar items turned off.
var statusBarRule = rule{
	validate: func(s *api.Settings) error {
		if len(s.Editor.StatusBarHidden) > Rules.MaxStatusHide {
			return fmt.Errorf("editor.statusBarHidden: at most %d items", Rules.MaxStatusHide)
		}
		for _, id := range s.Editor.StatusBarHidden {
			if !statusItemID.MatchString(id) {
				return fmt.Errorf("editor.statusBarHidden: invalid item %q", id)
			}
		}
		return nil
	},
	repair: func(s, _ *api.Settings) {
		kept := []string{}
		for _, id := range s.Editor.StatusBarHidden {
			if statusItemID.MatchString(id) && !slices.Contains(kept, id) && len(kept) < Rules.MaxStatusHide {
				kept = append(kept, id)
			}
		}
		s.Editor.StatusBarHidden = kept
	},
}

// shellRule: the terminal's shell is one line ("" = the login shell).
var shellRule = rule{
	validate: func(s *api.Settings) error {
		if len(s.Terminal.Shell) > Rules.MaxShellLength || strings.ContainsAny(s.Terminal.Shell, "\x00\n\r") {
			return errors.New("terminal.shell must be a single line")
		}
		return nil
	},
	repair: func(s, _ *api.Settings) {
		s.Terminal.Shell = strings.TrimSpace(s.Terminal.Shell)
		if len(s.Terminal.Shell) > Rules.MaxShellLength || strings.ContainsAny(s.Terminal.Shell, "\x00\n\r") {
			s.Terminal.Shell = ""
		}
	},
}

// keybindingsRule: shortcuts the user changed, action id → key combo ("" unbinds it).
var keybindingsRule = rule{
	validate: func(s *api.Settings) error {
		if len(s.Keybindings) > Rules.MaxKeybindings {
			return fmt.Errorf("keybindings: at most %d", Rules.MaxKeybindings)
		}
		for id, combo := range s.Keybindings {
			if err := checkKeybinding(id, combo); err != nil {
				return err
			}
		}
		return nil
	},
	repair: func(s, _ *api.Settings) {
		kept := map[string]string{}
		for _, id := range slices.Sorted(maps.Keys(s.Keybindings)) {
			if combo := s.Keybindings[id]; checkKeybinding(id, combo) == nil && len(kept) < Rules.MaxKeybindings {
				kept[id] = combo
			}
		}
		s.Keybindings = kept
	},
}

func checkKeybinding(id, combo string) error {
	switch {
	case !keybindingID.MatchString(id):
		return fmt.Errorf("keybindings: invalid action id %q", id)
	case len(combo) > Rules.MaxKeyComboLength:
		return fmt.Errorf("keybindings.%s: the key combination is too long", id)
	}
	return nil
}

// Validate checks a settings document a page sends; anything out of bounds is an error
// (wrapping ErrInvalid) naming each problem.
func Validate(s api.Settings) error {
	var errs []error
	for _, r := range rules {
		if err := r.validate(&s); err != nil {
			errs = append(errs, err)
		}
	}
	if err := errors.Join(errs...); err != nil {
		return fmt.Errorf("%w: %w", ErrInvalid, err)
	}
	return nil
}

// Normalize puts a settings document right, e.g. one read from a hand-edited file:
// numbers are clamped into range, unknown choices and malformed text get their default,
// invalid list entries are dropped, and every known language gets an entry (languages
// Milli doesn't know are kept, so removing a definition loses nothing). The result always
// passes Validate.
func Normalize(s api.Settings, langDefaults map[string]string) api.Settings {
	def := Defaults(langDefaults)
	for _, r := range rules {
		r.repair(&s, &def)
	}
	langs := def.Languages
	for id, ls := range s.Languages {
		langs[id] = ls // already repaired by languagesRule
	}
	s.Languages = langs
	return s
}
