package settings

import (
	"encoding/json"
	"slices"
	"strings"

	"milli/internal/api"
	"milli/internal/tomldoc"
)

// maxRecentFolders is how many recently opened folders are remembered (with their recent
// files, open folders and files, and STDIN texts: a file each).
const maxRecentFolders = 30

// maxRecentFiles is how many recently opened files are remembered in each of them.
const maxRecentFiles = 20

// maxExpandedFolders is how many open folders in Files are remembered in each of them.
const maxExpandedFolders = 500

// maxPanelSize bounds the remembered panel sizes (pixels).
const maxPanelSize = 4000

// maxTimer bounds the stopwatch's and the timer's times (100 hours, in milliseconds).
const maxTimer = 100 * 60 * 60 * 1000

// State returns what Milli remembers: state.toml, put right by cleanState, with the
// folders' parts from their files.
func (s *Store) State() (api.State, error) {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	st, _, err := s.stateDocLocked()
	if err != nil {
		return api.State{}, err
	}
	return s.withFolders(st), nil
}

// RecentFolders returns the opened folders, most recent first, and the one to reopen. (State
// reads a file for each folder too.)
func (s *Store) RecentFolders() (recent []string, last string, err error) {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	st, _, err := s.stateDocLocked()
	return st.RecentFolders, st.LastFolder, err
}

// stateDocLocked reads state.toml (not the folders' parts) leniently: a bad value is left at its default (Milli's
// own file: the next save puts it right). Doc.Newer: written by a newer Milli, so it isn't
// saved over (this Milli then remembers nothing new until it's updated).
func (s *Store) stateDocLocked() (api.State, tomldoc.Doc, error) {
	st := api.State{}
	doc, err := s.readDoc(stateFile, &st)
	if err != nil {
		return api.State{}, doc, err
	}
	return cleanState(st), doc, nil
}

// writeState saves state.toml, unless a newer Milli wrote it.
func (s *Store) writeState(st api.State, doc tomldoc.Doc) error {
	if doc.Newer {
		return nil
	}
	_, _, err := s.write(stateFile, st)
	return err
}

// PatchState applies a partial update.
func (s *Store) PatchState(p api.StatePatch) error {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	st, doc, err := s.stateDocLocked()
	if err != nil {
		return err
	}
	if err := s.patchFolders(p, st.RecentFolders); err != nil {
		return err
	}
	if !patchesGlobal(p) {
		return nil // a folder's change writes only its file
	}
	for path, lang := range p.LanguageOverrides {
		if lang == "" {
			delete(st.LanguageOverrides, path) // back to detecting it
		} else {
			st.LanguageOverrides[path] = lang
		}
	}
	if p.Layout != nil && validLayout(*p.Layout) {
		st.Layout = *p.Layout
	}
	setIf(&st.ExplorerWidth, p.ExplorerWidth)
	setIf(&st.ExplorerHidden, p.ExplorerHidden)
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
	return s.writeState(cleanState(st), doc)
}

// validLayout reports whether a text can be kept as a layout: what's in it is the page's.
func validLayout(text string) bool {
	return len(text) <= api.MaxLayoutBytes && (text == "" || json.Valid([]byte(text)))
}

// patchesGlobal reports whether a patch changes state.toml (not only folders' files).
func patchesGlobal(p api.StatePatch) bool {
	return len(p.LanguageOverrides) > 0 || p.Layout != nil || p.ExplorerWidth != nil || p.ExplorerHidden != nil || p.IOPanelWidth != nil ||
		p.StdinHeight != nil || p.IOPanelCollapsed != nil || p.StdinCollapsed != nil || p.OutputCollapsed != nil ||
		p.IOMode != nil || p.TestCases != nil || p.CasesAllShown != nil || p.CaseHeights != nil || p.CasePanel != nil ||
		p.Timer != nil || p.Terminal != nil || p.Board != nil
}

// SetLastFolder records the folder to reopen at startup ("" = none: temporary files) and
// moves it to the front of the recent folders.
func (s *Store) SetLastFolder(path string) error {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	st, doc, err := s.stateDocLocked()
	if err != nil {
		return err
	}
	st.LastFolder = path
	if path != "" {
		st.RecentFolders = append([]string{path}, st.RecentFolders...)
	}
	st = cleanState(st)
	if err = s.writeState(st, doc); err != nil {
		return err
	}
	s.keepFolders(st.RecentFolders)
	return nil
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
	if !validLayout(st.Layout) {
		st.Layout = ""
	}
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

// cleanTimer keeps the stopwatch's and the timer's values in range.
func cleanTimer(t api.Timer) api.Timer {
	if t.Shown != "timer" {
		t.Shown = "stopwatch"
	}
	t.StartedAt = max(t.StartedAt, 0)
	for _, ms := range []*int64{&t.Stopwatch, &t.Timer, &t.Length} {
		*ms = min(max(*ms, 0), maxTimer)
	}
	return t
}

func setIf[T any](dst *T, v *T) {
	if v != nil {
		*dst = *v
	}
}
