package runner

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
)

// RunMode decides which source files are placed in the temporary run directory.
// v1 only has SingleFileMode; a future ProjectMode (copying sibling files) plugs in here
// without changing the pipeline, handlers or API beyond a new request option.
type RunMode interface {
	Name() string
	// Prepare writes the sources for req into dir and returns the entry source path.
	Prepare(ctx context.Context, dir string, req Request) (string, error)
}

// SingleFileMode writes exactly one file — the active tab's content under its original
// name — so nothing else from the user's folder is visible to the compiler or program.
type SingleFileMode struct{}

// Name implements RunMode.
func (SingleFileMode) Name() string { return "single-file" }

// Prepare implements RunMode.
func (SingleFileMode) Prepare(_ context.Context, dir string, req Request) (string, error) {
	src := filepath.Join(dir, req.FileName)
	if err := os.WriteFile(src, []byte(req.Content), 0o600); err != nil {
		return "", fmt.Errorf("write source file: %w", err)
	}
	return src, nil
}
