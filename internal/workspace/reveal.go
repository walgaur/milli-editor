package workspace

import (
	"fmt"
	"os/exec"
	"path/filepath"
	"runtime"
)

// revealCommand returns the command that shows a path in the OS file manager: a folder
// is opened; a file is selected in its folder where the platform supports it.
func revealCommand(abs string, isDir bool) *exec.Cmd {
	switch runtime.GOOS {
	case "darwin":
		if isDir {
			return exec.Command("open", abs)
		}
		return exec.Command("open", "-R", abs)
	case "windows":
		if isDir {
			return exec.Command("explorer", abs)
		}
		return exec.Command("explorer", "/select,"+abs)
	default:
		if !isDir {
			abs = filepath.Dir(abs)
		}
		return exec.Command("xdg-open", abs)
	}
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
