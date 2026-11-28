package settings

import (
	"errors"
	"fmt"
	"slices"

	"milli/internal/api"
)

// Bounds and choices for settings values.
const (
	MinFontSize      = 8
	MaxFontSize      = 32
	MinMemoryLimitMB = 16
	MaxMemoryLimitMB = 1 << 20
	MinOutputLimitMB = 1
	MaxOutputLimitMB = 1024
)

// ErrInvalid marks a settings document that failed validation.
var ErrInvalid = errors.New("invalid settings")

var (
	themes      = []string{"light", "dark"}
	colorThemes = []string{"default", "high-contrast"}
	tabSizes    = []int{2, 4, 8}
	// Engines are the editor implementations the frontend can load.
	engines = []string{"monaco", "codemirror", "ace", "codejar"}
)

// Defaults returns the default settings document.
func Defaults(langDefaults map[string]string) api.Settings {
	langs := make(map[string]api.LanguageSettings, len(langDefaults))
	for id, flags := range langDefaults {
		langs[id] = api.LanguageSettings{Flags: flags}
	}
	return api.Settings{
		Editor: api.EditorSettings{
			FontSize:   14,
			Theme:      "dark",
			ColorTheme: "default",
			WordWrap:   false,
			TabSize:    4,
			Engine:     "monaco",
		},
		Languages: langs,
		Limits: api.LimitSettings{
			MemoryLimitMB: 1024,
			OutputLimitMB: 2,
		},
	}
}

// Validate rejects out-of-range values in a settings document submitted by a client.
func Validate(s api.Settings) error {
	var errs []error
	if s.Editor.FontSize < MinFontSize || s.Editor.FontSize > MaxFontSize {
		errs = append(errs, fmt.Errorf("editor.fontSize must be between %d and %d", MinFontSize, MaxFontSize))
	}
	if !slices.Contains(themes, s.Editor.Theme) {
		errs = append(errs, fmt.Errorf("editor.theme must be one of %v", themes))
	}
	if !slices.Contains(colorThemes, s.Editor.ColorTheme) {
		errs = append(errs, fmt.Errorf("editor.colorTheme must be one of %v", colorThemes))
	}
	if !slices.Contains(tabSizes, s.Editor.TabSize) {
		errs = append(errs, fmt.Errorf("editor.tabSize must be one of %v", tabSizes))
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
	if !slices.Contains(colorThemes, s.Editor.ColorTheme) {
		s.Editor.ColorTheme = def.Editor.ColorTheme
	}
	if !slices.Contains(tabSizes, s.Editor.TabSize) {
		s.Editor.TabSize = def.Editor.TabSize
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
		langs[id] = ls
	}
	s.Languages = langs
	return s
}
