package terminal

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"milli/internal/process"
)

// Shell is the shell a terminal runs: the setting (a program and its arguments), else
// $SHELL, else bash or sh.
func Shell(setting string) ([]string, error) {
	if args := strings.Fields(setting); len(args) > 0 {
		path, err := exec.LookPath(args[0])
		if err != nil {
			return nil, errors.New("shell " + args[0] + " not found (Settings → Terminal)")
		}
		return append([]string{path}, args[1:]...), nil
	}
	for _, sh := range []string{os.Getenv("SHELL"), "/bin/bash", "/bin/sh"} {
		if sh == "" {
			continue
		}
		if path, err := exec.LookPath(sh); err == nil {
			return []string{path}, nil
		}
	}
	return nil, errors.New("no shell found: set one in Settings → Terminal")
}

// Dir is where a new shell starts: cwd if it's a folder (absolute, or relative to root,
// the open folder), else root, else the home folder.
func Dir(cwd, root string) string {
	if cwd != "" {
		dir := cwd
		if !filepath.IsAbs(dir) && root != "" {
			dir = filepath.Join(root, dir)
		}
		if info, err := os.Stat(dir); err == nil && info.IsDir() {
			return filepath.Clean(dir)
		}
	}
	if root != "" {
		return root
	}
	home, _ := os.UserHomeDir()
	return home
}

// Env is env (Milli's environment) for a shell: it says what kind of terminal it's in,
// without a size or program name meant for another terminal, and without systemd's and
// Milli's own variables (process.ServiceVar).
func Env(env []string) []string {
	set := map[string]string{"TERM": "xterm-256color", "COLORTERM": "truecolor", "TERM_PROGRAM": "milli"}
	out := make([]string, 0, len(env)+len(set))
	for _, kv := range env {
		name, _, _ := strings.Cut(kv, "=")
		if _, ours := set[name]; ours || name == "TERM_PROGRAM_VERSION" || name == "COLUMNS" || name == "LINES" || process.ServiceVar(name) {
			continue
		}
		out = append(out, kv)
	}
	for k, v := range set {
		out = append(out, k+"="+v)
	}
	return out
}
