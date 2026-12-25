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
)

// Each open file's STDIN text is kept on its own, one file per folder in stdin/ (named by a
// hash of the folder's path): a save carries one file's text, and state.toml stays small.

const stdinDir = "stdin"

// ErrStdinTooLarge is a STDIN text over api.MaxTestBytes.
var ErrStdinTooLarge = fmt.Errorf("an input can be at most %d KB", api.MaxTestBytes>>10)

type stdinFile struct {
	Folder string            `toml:"folder"`
	Texts  map[string]string `toml:"texts"`
}

func stdinName(folder string) string {
	sum := sha256.Sum256([]byte(folder))
	return filepath.Join(stdinDir, hex.EncodeToString(sum[:8])+".toml")
}

// validOpenPath reports whether p can be an open file's path: relative to its folder.
func validOpenPath(p string) bool {
	return p != "" && !strings.HasPrefix(p, "/") && len(p) < 4096
}

// Stdin returns the STDIN texts kept for the files open in a folder ("" = the temporary
// files), by their paths relative to it.
func (s *Store) Stdin(folder string) map[string]string {
	s.stdinMu.Lock()
	defer s.stdinMu.Unlock()
	return s.readStdin(folder)
}

// readStdin reads a folder's texts; a file that can't be read is Milli's scratch, so it
// counts as none (and is replaced at the next save).
func (s *Store) readStdin(folder string) map[string]string {
	var f stdinFile
	texts := map[string]string{}
	if _, err := s.read(stdinName(folder), &f); err != nil || f.Folder != folder {
		return texts
	}
	for p, t := range f.Texts {
		if validOpenPath(p) && t != "" && len(t) <= api.MaxTestBytes {
			texts[p] = t
		}
	}
	return texts
}

func (s *Store) writeStdin(folder string, texts map[string]string) error {
	name := stdinName(folder)
	if len(texts) == 0 {
		if err := os.Remove(s.path(name)); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return fmt.Errorf("remove %s: %w", name, err)
		}
		return nil
	}
	if err := os.MkdirAll(s.path(stdinDir), 0o700); err != nil {
		return fmt.Errorf("create %s: %w", stdinDir, err)
	}
	_, _, err := s.write(name, stdinFile{Folder: folder, Texts: texts})
	return err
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
	st, err := s.State()
	if err != nil {
		return err
	}
	if in.Folder != "" && !slices.Contains(st.RecentFolders, in.Folder) {
		return nil // nothing is kept for it
	}
	s.stdinMu.Lock()
	defer s.stdinMu.Unlock()
	texts := s.readStdin(in.Folder)
	if in.Text == "" {
		delete(texts, in.Path)
	} else {
		texts[in.Path] = in.Text
	}
	if len(texts) > api.MaxOpenFiles {
		keepOpen(texts, st.OpenFiles[in.Folder], in.Path)
	}
	return s.writeStdin(in.Folder, texts)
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

// keepStdinOf drops the texts of files no longer open in a folder (closed tabs). Called
// with stateMu held.
func (s *Store) keepStdinOf(folder string, open api.OpenFiles) error {
	s.stdinMu.Lock()
	defer s.stdinMu.Unlock()
	texts := s.readStdin(folder)
	n := len(texts)
	keepOpen(texts, open, "")
	if len(texts) == n {
		return nil
	}
	return s.writeStdin(folder, texts)
}

// keepStdinFolders removes the texts of folders no longer recent. Called with stateMu held.
func (s *Store) keepStdinFolders(recent []string) {
	s.stdinMu.Lock()
	defer s.stdinMu.Unlock()
	entries, err := os.ReadDir(s.path(stdinDir))
	if err != nil {
		return
	}
	keep := map[string]bool{filepath.Base(stdinName("")): true}
	for _, f := range recent {
		keep[filepath.Base(stdinName(f))] = true
	}
	for _, e := range entries {
		if !keep[e.Name()] {
			_ = os.Remove(filepath.Join(s.path(stdinDir), e.Name()))
		}
	}
}
