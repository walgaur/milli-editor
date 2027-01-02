package settings

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"

	"github.com/pelletier/go-toml/v2"

	"milli/internal/api"
	"milli/internal/tomldoc"
)

// Before format 2 of state.toml, what Milli remembers was in the config folder (synced
// with dotfiles, where it doesn't belong): state.toml with every folder's parts in it,
// stdin/<hash>.toml with each folder's STDIN texts, and session.toml. moveLegacy moves it
// all to the state folder, once: the folders' parts each to its folder's file. Nothing is
// lost; the old files go only once the new ones are written.
//
// v0.0.7 and older are the ones that wrote format 1: this file can go a few releases after
// the first stable one that has it.

const legacyStdinDir = "stdin"

// legacyFolders are the folders' parts of a format 1 state.toml.
type legacyFolders struct {
	RecentFiles     map[string][]string      `toml:"recent_files"`
	ExpandedFolders map[string][]string      `toml:"expanded_folders"`
	OpenFiles       map[string]api.OpenFiles `toml:"open_files"`
}

// legacyStdin is a stdin/<hash>.toml file.
type legacyStdin struct {
	Folder string            `toml:"folder"`
	Texts  map[string]string `toml:"texts"`
}

func (s *Store) moveLegacy() {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	oldState := filepath.Join(s.dir, stateFile)
	if data, err := os.ReadFile(oldState); err == nil && !exists(s.path(stateFile)) {
		if s.moveLegacyState(data) == nil {
			_ = os.Remove(oldState)
			_ = os.RemoveAll(filepath.Join(s.dir, legacyStdinDir))
		}
	}
	oldSession := filepath.Join(s.dir, sessionFile)
	if data, err := os.ReadFile(oldSession); err == nil {
		if exists(s.path(sessionFile)) || os.WriteFile(s.path(sessionFile), data, 0o600) == nil {
			_ = os.Remove(oldSession)
		}
	}
}

// moveLegacyState writes the folders' files and then state.toml from a format 1
// state.toml (and the stdin/ files beside it).
func (s *Store) moveLegacyState(data []byte) error {
	st := api.State{}
	if _, err := tomldoc.Read(data, &st, migrations[stateFile]); err != nil {
		return err
	}
	st.Layout = s.withTerminalMode(st.Layout)
	st = cleanState(st)
	var per legacyFolders
	_ = toml.Unmarshal(data, &per) // a part that can't be read is left behind
	stdin := s.legacyStdin()
	for _, folder := range append([]string{""}, st.RecentFolders...) {
		f := emptyFolder(folder)
		if folder != "" {
			f.RecentFiles = per.RecentFiles[folder]
			f.ExpandedFolders = per.ExpandedFolders[folder]
		}
		if open, ok := per.OpenFiles[folder]; ok {
			f.Open = open
		}
		if texts, ok := stdin[folder]; ok {
			f.Stdin = texts
		}
		f = cleanFolder(f)
		if err := s.writeFolder(f, tomldoc.Doc{}); err != nil {
			return err
		}
	}
	_, _, err := s.write(stateFile, st) // last: once it's there, the move is done
	return err
}

// legacyStdin reads the stdin/ files: each folder's texts.
func (s *Store) legacyStdin() map[string]map[string]string {
	out := map[string]map[string]string{}
	dir := filepath.Join(s.dir, legacyStdinDir)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return out
	}
	for _, e := range entries {
		data, err := os.ReadFile(filepath.Join(dir, e.Name()))
		var f legacyStdin
		if err == nil && toml.Unmarshal(data, &f) == nil && f.Texts != nil {
			out[f.Folder] = f.Texts
		}
	}
	return out
}

func exists(path string) bool {
	_, err := os.Stat(path)
	return !errors.Is(err, fs.ErrNotExist)
}
