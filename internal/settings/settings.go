package settings

import (
	"errors"
	"fmt"
	"maps"
	"slices"

	"milli/internal/api"
	"milli/internal/tomldoc"
)

// ErrChanged is returned by SaveSettings when settings.toml changed on disk (edited by
// hand, or saved from another page) since the settings being saved were read. The page
// then reads them again and re-applies its change, so the other change isn't lost.
var ErrChanged = errors.New("settings.toml changed since the page read it")

// ErrNotSaved: settings.toml isn't saved over while it was written by a newer Milli, or
// has values Milli can't read (Settings.Problem says which); saving would lose them.
var ErrNotSaved = errors.New("settings not saved")

// Settings returns the settings: settings.toml over the defaults, put right by Normalize.
// Version names the file's content, for SaveSettings.
func (s *Store) Settings() (api.Settings, error) {
	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	return s.settingsLocked()
}

// settingsLocked reads the settings, parsing the file only when it changed on disk. It
// returns a copy, so callers may change it.
func (s *Store) settingsLocked() (api.Settings, error) {
	if st, exists := s.statFile(settingsFile); exists {
		if cached, ok := s.settings.get(st); ok {
			return cloneSettings(cached), nil
		}
	}
	data, st, exists, err := s.readFile(settingsFile)
	if err != nil {
		return api.Settings{}, err
	}
	settings := Defaults(s.langDefaults)
	var doc tomldoc.Doc
	if exists {
		if doc, err = tomldoc.Read(data, &settings, migrations[settingsFile]); err != nil {
			return api.Settings{}, s.decodeError(settingsFile, data, err)
		}
	}
	settings = Normalize(settings, s.langDefaults)
	settings.Version = fileVersion(data, exists)
	settings.Problem = doc.Problem(s.shownPath(settingsFile))
	if exists {
		s.settings.set(st, cloneSettings(settings))
	}
	return settings, nil
}

// SaveSettings checks a settings document a page sends and saves it, returning what was
// saved (with its new Version). It fails with ErrInvalid for values out of bounds, and
// with ErrChanged when in.Version isn't the file's current version ("" skips that check).
// A settings.toml with a mistake in it is never overwritten: that would lose the edit.
func (s *Store) SaveSettings(in api.Settings) (api.Settings, error) {
	if err := Validate(in); err != nil {
		return api.Settings{}, err
	}
	in = Normalize(in, s.langDefaults)
	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	current, err := s.settingsLocked()
	if err != nil {
		return api.Settings{}, fmt.Errorf("fix it first: %w", err)
	}
	if current.Problem != "" {
		return api.Settings{}, fmt.Errorf("%w: %s", ErrNotSaved, current.Problem)
	}
	if in.Version != "" && in.Version != current.Version {
		return api.Settings{}, ErrChanged
	}
	in.Problem = ""
	data, st, err := s.write(settingsFile, in)
	if err != nil {
		return api.Settings{}, err
	}
	in.Version = fileVersion(data, true)
	s.settings.set(st, cloneSettings(in))
	return in, nil
}

// cloneSettings copies the maps and slices of a settings document.
func cloneSettings(s api.Settings) api.Settings {
	s.Editor.ColorThemes = maps.Clone(s.Editor.ColorThemes)
	s.Editor.StatusBarHidden = slices.Clone(s.Editor.StatusBarHidden)
	langs := make(map[string]api.LanguageSettings, len(s.Languages))
	for id, ls := range s.Languages {
		ls.Paths, ls.Skip = slices.Clone(ls.Paths), slices.Clone(ls.Skip)
		langs[id] = ls
	}
	s.Languages = langs
	s.Keybindings = maps.Clone(s.Keybindings)
	return s
}
