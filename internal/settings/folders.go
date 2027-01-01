package settings

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"milli/internal/api"
	"milli/internal/tomldoc"
)

// Milli remembers some things per folder: its recent files (Quick Open), the folders open
// in Files, the files open in tabs (with the test case picked in each) and each open file's
// STDIN text. Each folder has a small file of its own in the state folder,
// folders/<hash>.toml (named by a hash of the folder's path; "" is the temporary files),
// so a change in one folder writes only that folder's file. A folder that leaves the
// recent ones loses its file.

const foldersDir = "folders"

// ErrStdinTooLarge is a STDIN text over api.MaxTestBytes.
var ErrStdinTooLarge = fmt.Errorf("an input can be at most %d KB", api.MaxTestBytes>>10)

type folderFile struct {
	Folder          string            `toml:"folder"`
	RecentFiles     []string          `toml:"recent_files"`
	ExpandedFolders []string          `toml:"expanded_folders"`
	Open            api.OpenFiles     `toml:"open"`
	Stdin           map[string]string `toml:"stdin"`
}

func folderName(folder string) string {
	sum := sha256.Sum256([]byte(folder))
	return filepath.Join(foldersDir, hex.EncodeToString(sum[:8])+".toml")
}

func emptyFolder(folder string) folderFile {
	return folderFile{
		Folder:          folder,
		RecentFiles:     []string{},
		ExpandedFolders: []string{},
		Open:            api.OpenFiles{Files: []api.OpenFile{}},
		Stdin:           map[string]string{},
	}
}

func (f folderFile) empty() bool {
	return len(f.RecentFiles) == 0 && len(f.ExpandedFolders) == 0 && len(f.Open.Files) == 0 && len(f.Stdin) == 0
}

// readFolder reads a folder's file. One that can't be read is Milli's own scratch: it
// counts as empty (and is replaced at the next save). Called with stateMu held.
func (s *Store) readFolder(folder string) (folderFile, tomldoc.Doc) {
	f := emptyFolder(folder)
	doc, err := s.readDoc(folderName(folder), &f)
	if err != nil || f.Folder != folder {
		return emptyFolder(folder), tomldoc.Doc{Format: formats[foldersDir]}
	}
	return cleanFolder(f), doc
}

// writeFolder saves a folder's file (an empty one is removed), unless a newer Milli
// wrote it. Called with stateMu held.
func (s *Store) writeFolder(f folderFile, doc tomldoc.Doc) error {
	if doc.Newer {
		return nil
	}
	name := folderName(f.Folder)
	if f.empty() {
		if err := os.Remove(s.path(name)); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return fmt.Errorf("remove %s: %w", name, err)
		}
		return nil
	}
	if err := os.MkdirAll(s.path(foldersDir), 0o700); err != nil {
		return fmt.Errorf("create %s: %w", foldersDir, err)
	}
	_, _, err := s.write(name, f)
	return err
}

// keepFolders removes the files of folders no longer recent (the temporary files' stays).
// Called with stateMu held.
func (s *Store) keepFolders(recent []string) {
	entries, err := os.ReadDir(s.path(foldersDir))
	if err != nil {
		return
	}
	keep := map[string]bool{filepath.Base(folderName("")): true}
	for _, f := range recent {
		keep[filepath.Base(folderName(f))] = true
	}
	for _, e := range entries {
		if !keep[e.Name()] {
			_ = os.Remove(filepath.Join(s.path(foldersDir), e.Name()))
		}
	}
}

// ForgetTemporary deletes what stateDir (DefaultStateDir) keeps about the temporary files:
// what was open, with the STDIN texts. For when the files themselves are gone. It needs no
// Store: the process that cleans up after a crashed Milli has none.
func ForgetTemporary(stateDir string) error {
	err := os.Remove(filepath.Join(stateDir, folderName("")))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	return err
}

// withFolders fills in the folders' parts of st, from the files of the recent folders
// and the temporary files. Called with stateMu held.
func (s *Store) withFolders(st api.State) api.State {
	st.RecentFiles, st.ExpandedFolders, st.OpenFiles = map[string][]string{}, map[string][]string{}, map[string]api.OpenFiles{}
	for _, folder := range append([]string{""}, st.RecentFolders...) {
		f, _ := s.readFolder(folder)
		if len(f.RecentFiles) > 0 {
			st.RecentFiles[folder] = f.RecentFiles
		}
		if len(f.ExpandedFolders) > 0 {
			st.ExpandedFolders[folder] = f.ExpandedFolders
		}
		if len(f.Open.Files) > 0 {
			st.OpenFiles[folder] = f.Open
		}
	}
	return st
}

// patchFolders applies the folders' parts of a patch, writing each folder's file once.
// Only the recent folders and the temporary files are kept. Called with stateMu held.
func (s *Store) patchFolders(p api.StatePatch, recent []string) error {
	folders := map[string]bool{}
	for f := range p.RecentFiles {
		folders[f] = true
	}
	for f := range p.ExpandedFolders {
		folders[f] = true
	}
	for f := range p.OpenFiles {
		folders[f] = true
	}
	for folder := range folders {
		if folder != "" && !slices.Contains(recent, folder) {
			continue
		}
		f, doc := s.readFolder(folder)
		if list, ok := p.RecentFiles[folder]; ok {
			f.RecentFiles = list
		}
		if list, ok := p.ExpandedFolders[folder]; ok {
			f.ExpandedFolders = list
		}
		if open, ok := p.OpenFiles[folder]; ok {
			f.Open = open
			keepOpen(f.Stdin, open, "") // a closed tab's text goes
		}
		if err := s.writeFolder(cleanFolder(f), doc); err != nil {
			return err
		}
	}
	return nil
}

// cleanFolder keeps a folder's file in range: relative paths, no repeats, the caps; no
// recent files or open folders for the temporary files (their folder is a new one each
// time).
func cleanFolder(f folderFile) folderFile {
	f.RecentFiles = cleanList(f.RecentFiles, maxRecentFiles)
	f.ExpandedFolders = cleanList(f.ExpandedFolders, maxExpandedFolders)
	if f.Folder == "" {
		f.RecentFiles, f.ExpandedFolders = []string{}, []string{}
	}
	f.Open = cleanOpen(f.Open)
	stdin := map[string]string{}
	for p, t := range f.Stdin {
		if validOpenPath(p) && t != "" && len(t) <= api.MaxTestBytes {
			stdin[p] = t
		}
	}
	if len(stdin) > api.MaxOpenFiles {
		keepOpen(stdin, f.Open, "")
	}
	f.Stdin = stdin
	return f
}

// cleanList keeps relative paths, without repeats, at most limit.
func cleanList(list []string, limit int) []string {
	kept := []string{}
	for _, f := range list {
		if validOpenPath(f) && !slices.Contains(kept, f) && len(kept) < limit {
			kept = append(kept, f)
		}
	}
	return kept
}

// cleanOpen keeps what's open in a folder: relative paths, no repeats, at most
// api.MaxOpenFiles; a case position in range; an active file that is one of them.
func cleanOpen(open api.OpenFiles) api.OpenFiles {
	kept := api.OpenFiles{Files: []api.OpenFile{}}
	for _, f := range open.Files {
		if !validOpenPath(f.Path) || len(kept.Files) >= api.MaxOpenFiles ||
			slices.ContainsFunc(kept.Files, func(k api.OpenFile) bool { return k.Path == f.Path }) {
			continue
		}
		f.Case = clamp(f.Case, 0, api.MaxTestCases-1)
		kept.Files = append(kept.Files, f)
		if f.Path == open.Active {
			kept.Active = f.Path
		}
	}
	if validLayout(open.Panes) {
		kept.Panes = open.Panes
	}
	return kept
}

// validOpenPath reports whether p can be a path in a folder: relative to it.
func validOpenPath(p string) bool {
	return p != "" && !strings.HasPrefix(p, "/") && len(p) < 4096
}

// keepOpen drops the texts of files not open (but keeps the one being saved, whose tab may
// be newer than the list).
func keepOpen(texts map[string]string, open api.OpenFiles, saving string) {
	for p := range texts {
		if p != saving && !slices.ContainsFunc(open.Files, func(f api.OpenFile) bool { return f.Path == p }) {
			delete(texts, p)
		}
	}
}

// Stdin returns the STDIN texts kept for the files open in a folder ("" = the temporary
// files), by their paths relative to it.
func (s *Store) Stdin(folder string) map[string]string {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	f, _ := s.readFolder(folder)
	return f.Stdin
}

// SetStdin keeps a file's STDIN text ("" removes it), in a recent folder or the temporary
// files.
func (s *Store) SetStdin(in api.SaveStdin) error {
	if (in.Folder != "" && !filepath.IsAbs(in.Folder)) || !validOpenPath(in.Path) {
		return fmt.Errorf("%w: not an open file's path", ErrInvalid)
	}
	if len(in.Text) > api.MaxTestBytes {
		return ErrStdinTooLarge
	}
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	st, _, err := s.stateDocLocked()
	if err != nil {
		return err
	}
	if in.Folder != "" && !slices.Contains(st.RecentFolders, in.Folder) {
		return nil // nothing is kept for it
	}
	f, doc := s.readFolder(in.Folder)
	if in.Text == "" {
		delete(f.Stdin, in.Path)
	} else {
		f.Stdin[in.Path] = in.Text
	}
	if len(f.Stdin) > api.MaxOpenFiles {
		keepOpen(f.Stdin, f.Open, in.Path)
	}
	return s.writeFolder(f, doc)
}
