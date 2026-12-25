package settings

import (
	"slices"
	"strings"

	"milli/internal/api"
)

// maxRecentFolders is how many recently opened folders are remembered.
const maxRecentFolders = 10

// maxRecentFiles is how many recently opened files are remembered in each of them.
const maxRecentFiles = 20

// maxPanelSize bounds the remembered panel sizes (pixels).
const maxPanelSize = 4000

// maxTimer bounds the timer's times (100 hours, in milliseconds).
const maxTimer = 100 * 60 * 60 * 1000

// State returns state.toml, put right by cleanState.
func (s *Store) State() (api.State, error) {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	return s.stateLocked()
}

func (s *Store) stateLocked() (api.State, error) {
	st := api.State{}
	if _, err := s.read(stateFile, &st); err != nil {
		return api.State{}, err
	}
	return cleanState(st), nil
}

// PatchState applies a partial update and returns the resulting state.
func (s *Store) PatchState(p api.StatePatch) (api.State, error) {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	st, err := s.stateLocked()
	if err != nil {
		return api.State{}, err
	}
	for path, lang := range p.LanguageOverrides {
		if lang == "" {
			delete(st.LanguageOverrides, path) // back to detecting it
		} else {
			st.LanguageOverrides[path] = lang
		}
	}
	for folder, files := range p.RecentFiles {
		if len(files) == 0 {
			delete(st.RecentFiles, folder)
		} else {
			st.RecentFiles[folder] = files
		}
	}
	setIf(&st.ExplorerWidth, p.ExplorerWidth)
	setIf(&st.IOPanelWidth, p.IOPanelWidth)
	setIf(&st.StdinHeight, p.StdinHeight)
	setIf(&st.IOPanelCollapsed, p.IOPanelCollapsed)
	setIf(&st.StdinCollapsed, p.StdinCollapsed)
	setIf(&st.OutputCollapsed, p.OutputCollapsed)
	if p.IOMode != nil && (*p.IOMode == "io" || *p.IOMode == "console") {
		st.IOMode = *p.IOMode // anything else (a page from another version) is ignored
	}
	setIf(&st.TestCases, p.TestCases)
	setIf(&st.CasesAllShown, p.CasesAllShown)
	setIf(&st.CaseHeights, p.CaseHeights)
	setIf(&st.CasePanel, p.CasePanel)
	setIf(&st.Timer, p.Timer)
	setIf(&st.Terminal, p.Terminal)
	setIf(&st.Board, p.Board)
	st = cleanState(st)
	if _, _, err := s.write(stateFile, st); err != nil {
		return api.State{}, err
	}
	return st, nil
}

// SetLastFolder records the folder to reopen at startup ("" = none: temporary files) and
// moves it to the front of the recent folders.
func (s *Store) SetLastFolder(path string) error {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	st, err := s.stateLocked()
	if err != nil {
		return err
	}
	st.LastFolder = path
	if path != "" {
		st.RecentFolders = append([]string{path}, st.RecentFolders...)
	}
	_, _, err = s.write(stateFile, cleanState(st))
	return err
}

// cleanState keeps the state in range, the same way whether it was read from a file
// (perhaps edited by hand) or patched by a page.
func cleanState(st api.State) api.State {
	if st.LanguageOverrides == nil {
		st.LanguageOverrides = map[string]string{}
	}
	recent := []string{}
	for _, p := range st.RecentFolders {
		if strings.HasPrefix(p, "/") && !slices.Contains(recent, p) && len(recent) < maxRecentFolders {
			recent = append(recent, p)
		}
	}
	st.RecentFolders = recent
	st.RecentFiles = cleanRecentFiles(st.RecentFiles, st.RecentFolders)
	st.ExplorerWidth = clamp(st.ExplorerWidth, 0, maxPanelSize)
	st.IOPanelWidth = clamp(st.IOPanelWidth, 0, maxPanelSize)
	st.StdinHeight = clamp(st.StdinHeight, 0, maxPanelSize)
	st.CaseHeights.Note = clamp(st.CaseHeights.Note, 0, maxPanelSize)
	st.CaseHeights.Input = clamp(st.CaseHeights.Input, 0, maxPanelSize)
	st.CaseHeights.Expected = clamp(st.CaseHeights.Expected, 0, maxPanelSize)
	st.CasePanel.CardHeight = clamp(st.CasePanel.CardHeight, 0, maxPanelSize)
	if st.IOMode != "io" && st.IOMode != "console" {
		st.IOMode = "" // the default, "io"
	}
	st.Timer = cleanTimer(st.Timer)
	st.Terminal = cleanTerminalLayout(st.Terminal)
	return st
}

// cleanRecentFiles keeps the recent files of the recent folders only (the temporary files'
// folder is a new one each time), at most maxRecentFiles each: relative paths, no
// repeats.
func cleanRecentFiles(files map[string][]string, folders []string) map[string][]string {
	out := map[string][]string{}
	for folder, list := range files {
		if !slices.Contains(folders, folder) {
			continue
		}
		kept := []string{}
		for _, f := range list {
			if f != "" && !strings.HasPrefix(f, "/") && len(f) < 4096 && !slices.Contains(kept, f) && len(kept) < maxRecentFiles {
				kept = append(kept, f)
			}
		}
		if len(kept) > 0 {
			out[folder] = kept
		}
	}
	return out
}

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

func setIf[T any](dst *T, v *T) {
	if v != nil {
		*dst = *v
	}
}
