package fonts

import (
	"os"
	"path/filepath"
)

// systemFontDirs are the macOS font locations (system, all users, current user).
func systemFontDirs() []string {
	dirs := []string{"/System/Library/Fonts", "/Library/Fonts"}
	if home, err := os.UserHomeDir(); err == nil {
		dirs = append(dirs, filepath.Join(home, "Library", "Fonts"))
	}
	return dirs
}
