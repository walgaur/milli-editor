package runner

import (
	"fmt"
	"os"
	"path/filepath"
)

// RunMode decides which source files go into a run's folder. SingleFileMode is the only
// one; a mode that copies the files next to it (a small project) would plug in here.
type RunMode interface {
	// Prepare writes the sources for req into dir and returns the path of the file to run.
	Prepare(dir string, req Request) (string, error)
}

// SingleFileMode writes exactly one file, the active tab's content under its own name, so
// nothing else from the user's folder is visible to the compiler or the program.
type SingleFileMode struct{}

// Prepare implements RunMode.
func (SingleFileMode) Prepare(dir string, req Request) (string, error) {
	src := filepath.Join(dir, req.FileName)
	if err := os.WriteFile(src, []byte(req.Content), 0o600); err != nil {
		return "", fmt.Errorf("write source file: %w", err)
	}
	return src, nil
}
