package workspace

import (
	"fmt"
	"os/exec"
	"path/filepath"
)

// revealCommand returns the command that shows a path in the desktop's file manager
// (xdg-open): a folder is opened; for a file, the folder containing it.
func revealCommand(abs string, isDir bool) *exec.Cmd {
	if !isDir {
		abs = filepath.Dir(abs)
	}
	return exec.Command("xdg-open", abs)
}

// startReveal launches the file manager without waiting for it.
func startReveal(abs string, isDir bool) error {
	cmd := revealCommand(abs, isDir)
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("open the file manager: %w", err)
	}
	go func() { _ = cmd.Wait() }() // reap
	return nil
}
