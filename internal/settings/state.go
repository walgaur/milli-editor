package settings

import (
	"slices"
	"strings"

	"milli/internal/api"
	"milli/internal/tomldoc"
)

// maxRecentFolders is how many recently opened folders are remembered.
const maxRecentFolders = 10

// maxRecentFiles is how many recently opened files are remembered in each of them.
const maxRecentFiles = 20

// maxExpandedFolders is how many open folders in Files are remembered in each of them.
const maxExpandedFolders = 500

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
	st, _, err := s.stateDocLocked()
	return st, err
}

// stateDocLocked reads state.toml leniently: a bad value is left at its default (Milli's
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

// PatchState applies a partial update and returns the resulting state.
func (s *Store) PatchState(p api.StatePatch) (api.State, error) {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	st, doc, err := s.stateDocLocked()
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
	patchLists(st.RecentFiles, p.RecentFiles)
	patchLists(st.ExpandedFolders, p.ExpandedFolders)
	for folder, open := range p.OpenFiles {
		if len(open.Files) == 0 {
			delete(st.OpenFiles, folder)
		} else {
			st.OpenFiles[folder] = open
		}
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
	st = cleanState(st)
	if err := s.writeState(st, doc); err != nil {
		return api.State{}, err
	}
	for folder := range p.OpenFiles {
		if err := s.keepStdinOf(folder, st.OpenFiles[folder]); err != nil {
			return api.State{}, err
		}
	}
	return st, nil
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
	s.keepStdinFolders(st.RecentFolders)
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
	st.RecentFiles = cleanFolderLists(st.RecentFiles, st.RecentFolders, maxRecentFiles)
	st.ExpandedFolders = cleanFolderLists(st.ExpandedFolders, st.RecentFolders, maxExpandedFolders)
	st.OpenFiles = cleanOpenFiles(st.OpenFiles, st.RecentFolders)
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

// patchLists replaces the list of each folder in patch; an empty list removes it.
func patchLists(lists, patch map[string][]string) {
	for folder, list := range patch {
		if len(list) == 0 {
			delete(lists, folder)
		} else {
			lists[folder] = list
		}
	}
}

// cleanFolderLists keeps the lists (recent files, open folders) of the recent folders only
// (the temporary files' folder is a new one each time), at most limit each: relative
// paths, no repeats.
func cleanFolderLists(lists map[string][]string, folders []string, limit int) map[string][]string {
	out := map[string][]string{}
	for folder, list := range lists {
		if !slices.Contains(folders, folder) {
			continue
		}
		kept := []string{}
		for _, f := range list {
			if f != "" && !strings.HasPrefix(f, "/") && len(f) < 4096 && !slices.Contains(kept, f) && len(kept) < limit {
				kept = append(kept, f)
			}
		}
		if len(kept) > 0 {
			out[folder] = kept
		}
	}
	return out
}

// cleanOpenFiles keeps what's open in the recent folders and the temporary files (""):
// relative paths, no repeats, at most api.MaxOpenFiles each; a case position in range;
// an active file that is one of them.
func cleanOpenFiles(all map[string]api.OpenFiles, folders []string) map[string]api.OpenFiles {
	out := map[string]api.OpenFiles{}
	for folder, open := range all {
		if folder != "" && !slices.Contains(folders, folder) {
			continue
		}
		kept := api.OpenFiles{Files: []api.OpenFile{}}
		for _, f := range open.Files {
			if f.Path == "" || strings.HasPrefix(f.Path, "/") || len(f.Path) >= 4096 || len(kept.Files) >= api.MaxOpenFiles ||
				slices.ContainsFunc(kept.Files, func(k api.OpenFile) bool { return k.Path == f.Path }) {
				continue
			}
			f.Case = clamp(f.Case, 0, api.MaxTestCases-1)
			kept.Files = append(kept.Files, f)
			if f.Path == open.Active {
				kept.Active = f.Path
			}
		}
		if len(kept.Files) > 0 {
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
