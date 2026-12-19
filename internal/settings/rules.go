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
	ColorThemeID  string   `json:"colorThemeId"`  // pattern of a colour theme id ("" allowed)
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
// web/src/state/settingsRules.gen.ts (and the settings types through web/src/api/settings.gen.ts),
// which TestRulesFile writes and keeps up to date.
var Rules = RuleSet{
	FontSize:      Range{8, 32},
	UIFontSize:    Range{9, 28},
	TabSizes:      []int{2, 4, 8},
	Themes:        []string{"light", "dark"},
	Engines:       []string{"monaco", "codemirror", "ace"},
	AutoSaves:     []string{"off", "delay", "focus"},
	AutoSaveDelay: Range{100, 10000},
	ColorThemeID:  `^(?:[a-z0-9][a-z0-9_-]{0,63})?$`, // "" = the engine's own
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
			ColorThemes:     map[string]api.ThemePair{},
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

// A rule is one setting: where it is (its path in the JSON document, "editor.fontSize"),
// what it accepts, how to check it (validate, for a page's save) and how to put it right
// (repair, for a file that may have been edited by hand). Repair must leave something
// validate accepts. The page gets every rule's path, kind and limits (settingsRules.gen.ts).
type rule struct {
	path string
	kind ruleKind
	// What a number, choice or text accepts (the others: nothing here).
	limits   Range
	values   any    // a choice's values ([]string or []int)
	re       string // a text's pattern
	lower    bool   // a text kept in lower case
	validate func(s *api.Settings) error
	repair   func(s, def *api.Settings)
}

// ruleKind is what kind of value a setting is, and so how it's checked.
type ruleKind string

const (
	kindNumber  ruleKind = "number"  // a whole number in a range; out of range is clamped
	kindChoice  ruleKind = "choice"  // one of a list; anything else becomes the default
	kindText    ruleKind = "text"    // text matching a pattern; anything else becomes the default
	kindToggle  ruleKind = "toggle"  // on or off: anything goes
	kindSpecial ruleKind = "special" // a list or map with its own checks (written out below, and on the page)
)

func number(path string, r Range, field func(*api.Settings) *int) rule {
	return rule{
		path: path, kind: kindNumber, limits: r,
		validate: func(s *api.Settings) error {
			if !r.contains(*field(s)) {
				return fmt.Errorf("%s must be between %d and %d", path, r.Min, r.Max)
			}
			return nil
		},
		repair: func(s, _ *api.Settings) { *field(s) = r.clamp(*field(s)) },
	}
}

func choice[T comparable](path string, values []T, field func(*api.Settings) *T) rule {
	return rule{
		path: path, kind: kindChoice, values: values,
		validate: func(s *api.Settings) error {
			if !slices.Contains(values, *field(s)) {
				return fmt.Errorf("%s must be one of %v", path, values)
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

func text(path string, re *regexp.Regexp, field func(*api.Settings) *string) rule {
	return rule{
		path: path, kind: kindText, re: re.String(),
		validate: func(s *api.Settings) error {
			if !re.MatchString(*field(s)) {
				return fmt.Errorf("%s: %q isn't allowed", path, *field(s))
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

func toggle(path string) rule {
	return rule{
		path: path, kind: kindToggle,
		validate: func(*api.Settings) error { return nil },
		repair:   func(_, _ *api.Settings) {},
	}
}

// lowerCase stores a text setting in lower case (after its own repair).
func lowerCase(r rule, field func(*api.Settings) *string) rule {
	repair := r.repair
	r.lower = true
	r.repair = func(s, def *api.Settings) {
		repair(s, def)
		*field(s) = strings.ToLower(*field(s))
	}
	return r
}

// rules lists every setting once (TestRulesCoverEverySetting checks that none is missing).
var rules = []rule{
	number("editor.fontSize", Rules.FontSize, func(s *api.Settings) *int { return &s.Editor.FontSize }),
	choice("editor.theme", Rules.Themes, func(s *api.Settings) *string { return &s.Editor.Theme }),
	colorThemesRule,
	toggle("editor.wordWrap"),
	choice("editor.tabSize", Rules.TabSizes, func(s *api.Settings) *int { return &s.Editor.TabSize }),
	choice("editor.engine", Rules.Engines, func(s *api.Settings) *string { return &s.Editor.Engine }),
	toggle("editor.smoothCaret"),
	toggle("editor.minimap"),
	text("editor.fontFamily", fontFamily, func(s *api.Settings) *string { return &s.Editor.FontFamily }),
	toggle("editor.showSystemUsage"),
	toggle("editor.gitChanges"),
	lowerCase(text("editor.accent", accentColour, func(s *api.Settings) *string { return &s.Editor.Accent }),
		func(s *api.Settings) *string { return &s.Editor.Accent }),
	statusBarRule,
	text("editor.uiFont", fontFamily, func(s *api.Settings) *string { return &s.Editor.UIFont }),
	number("editor.uiFontSize", Rules.UIFontSize, func(s *api.Settings) *int { return &s.Editor.UIFontSize }),
	choice("editor.autoSave", Rules.AutoSaves, func(s *api.Settings) *string { return &s.Editor.AutoSave }),
	number("editor.autoSaveDelay", Rules.AutoSaveDelay, func(s *api.Settings) *int { return &s.Editor.AutoSaveDelay }),
	languagesRule,
	number("limits.memoryLimitMB", Rules.MemoryLimitMB, func(s *api.Settings) *int { return &s.Limits.MemoryLimitMB }),
	number("limits.outputLimitMB", Rules.OutputLimitMB, func(s *api.Settings) *int { return &s.Limits.OutputLimitMB }),
	toggle("terminal.enabled"),
	toggle("terminal.allowRemote"),
	choice("terminal.mode", Rules.TerminalModes, func(s *api.Settings) *string { return &s.Terminal.Mode }),
	shellRule,
	text("terminal.fontFamily", fontFamily, func(s *api.Settings) *string { return &s.Terminal.FontFamily }),
	number("terminal.fontSize", Rules.FontSize, func(s *api.Settings) *int { return &s.Terminal.FontSize }),
	choice("terminal.colorTheme", Rules.TerminalThemes, func(s *api.Settings) *string { return &s.Terminal.ColorTheme }),
	choice("terminal.cursorStyle", Rules.TerminalCursors, func(s *api.Settings) *string { return &s.Terminal.CursorStyle }),
	toggle("terminal.cursorBlink"),
	toggle("terminal.copyOnSelect"),
	number("terminal.scrollback", Rules.Scrollback, func(s *api.Settings) *int { return &s.Terminal.Scrollback }),
	number("access.signOutAfter", Rules.SignOutAfter, func(s *api.Settings) *int { return &s.Access.SignOutAfter }),
	keybindingsRule,
}

// colorThemesRule: each engine's dark and light colour theme (engine id → pair; "" is the
// engine's own). The page owns each engine's catalog and uses the engine's own theme for an
// id it doesn't know, or one of the wrong kind (a light theme as the dark one). A file from
// before theme pairs has one theme per engine: it becomes both of that engine's themes (the
// page uses it for the mode it's made for).
var colorThemesRule = rule{
	path: "editor.colorThemes", kind: kindSpecial,
	validate: func(s *api.Settings) error {
		var errs []error
		for engine, pair := range s.Editor.ColorThemes {
			if !validThemePair(engine, pair) {
				errs = append(errs, fmt.Errorf("editor.colorThemes: %q = %+v isn't allowed", engine, pair))
			}
		}
		return errors.Join(errs...)
	},
	repair: func(s, _ *api.Settings) {
		kept := map[string]api.ThemePair{}
		for engine, id := range s.Editor.OldColorThemes {
			if _, ok := s.Editor.ColorThemes[engine]; !ok {
				kept[engine] = api.ThemePair{Dark: id, Light: id}
			}
		}
		s.Editor.OldColorThemes = nil
		for engine, pair := range s.Editor.ColorThemes {
			kept[engine] = pair
		}
		for engine, pair := range kept {
			if !slices.Contains(Rules.Engines, engine) {
				delete(kept, engine)
				continue
			}
			if !colorThemeID.MatchString(pair.Dark) {
				pair.Dark = ""
			}
			if !colorThemeID.MatchString(pair.Light) {
				pair.Light = ""
			}
			kept[engine] = pair
		}
		s.Editor.ColorThemes = kept
	},
}

func validThemePair(engine string, p api.ThemePair) bool {
	return slices.Contains(Rules.Engines, engine) && colorThemeID.MatchString(p.Dark) && colorThemeID.MatchString(p.Light)
}

// statusBarRule: the status bar items turned off.
var statusBarRule = rule{
	path: "editor.statusBarHidden", kind: kindSpecial,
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
	path: "terminal.shell", kind: kindSpecial,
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
	path: "keybindings", kind: kindSpecial,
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
