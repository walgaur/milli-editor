package toolchain

import (
	"errors"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// lookProgram turns a path from the settings into a program to run: "~/" is the home folder,
// a bare name is looked up on PATH. It must be an executable file.
func lookProgram(p string) (string, error) {
	program, err := expandPath(p)
	if err != nil {
		return "", err
	}
	if !strings.Contains(program, "/") {
		found, err := exec.LookPath(program)
		if err != nil {
			return "", errors.New("not found on PATH")
		}
		program = found
	}
	info, err := os.Stat(program)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return "", errors.New("not found")
	case err != nil:
		return "", errors.New("can't be read")
	case info.IsDir():
		return "", errors.New("is a folder, not a program")
	case info.Mode()&0o111 == 0:
		return "", errors.New("is not executable")
	}
	return program, nil
}

// isProgram reports whether path is an executable file (following links).
func isProgram(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir() && info.Mode()&0o111 != 0
}

// expandPath turns "~/" into the home folder.
func expandPath(path string) (string, error) {
	if rest, ok := strings.CutPrefix(path, "~/"); ok {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		return filepath.Join(home, rest), nil
	}
	return path, nil
}

// identity is the file that tells a program the user named apart from others: the one its
// links lead to. A virtual environment's python links to the Python it was made from, but
// runs with the environment's packages, so there it's the environment's own bin/python
// (which python3 and python3.13 beside it are too).
func identity(program string) (string, error) {
	real, err := filepath.EvalSymlinks(program)
	if err != nil {
		return "", err
	}
	bin, err := filepath.EvalSymlinks(filepath.Dir(program))
	if err != nil {
		return "", err
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(bin), "pyvenv.cfg")); err == nil {
		own := filepath.Join(bin, "python")
		if base, err := filepath.EvalSymlinks(own); err == nil && base == real {
			return own, nil
		}
	}
	return real, nil
}
