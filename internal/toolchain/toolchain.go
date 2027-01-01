// Package toolchain finds the compilers and interpreters on this machine. For each language
// it lists every one it finds: on PATH by program name (python3.14, g++-14, clang++), in the
// usual install folders of version managers (pyenv, nvm, SDKMAN, …), and the programs the
// user added in Settings → Languages. Run uses the newest one, or the one picked in the top
// bar. Milli doesn't install them; when none is found it says which program it looked for.
package toolchain

import (
	"time"

	"milli/internal/api"
)

// versionWorkers bounds the version commands run at once while scanning.
const versionWorkers = 8

// versionTimeout bounds a version command (a variable for tests).
var versionTimeout = 5 * time.Second

// Version is one compiler or interpreter found for a language.
type Version struct {
	// Path is the program as found or added (absolute). It is what runs, and what a pin in
	// the settings names: clang++ is a link to clang, and behaves as C++ only when run as
	// clang++, so the link is kept.
	Path string
	// Real is Path with symlinks resolved: the same program reached two ways is listed once
	// (an added virtual environment's python stays its own: identity).
	Real    string
	Family  string // "GCC", "Clang", "PyPy"; "" for the language's own interpreter
	Number  string // "3.14.0", "25.0.1", "26-ea"
	Line    string // first line of its version output
	Added   bool   // from the user's paths in Settings
	AddedAs string // the user's path as typed in Settings ("~/venv/bin/python"), when Added
	version version
}

// Label is how the version is shown: "3.14.0", or "GCC 14.2.0" when it has a family.
func (v Version) Label() string {
	if v.Family == "" {
		return v.Number
	}
	return v.Family + " " + v.Number
}

// Found is what a scan found for one language.
type Found struct {
	// Versions: the language's usual family first (GCC for C/C++), newest first.
	Versions []Version
	// Problems lists the user's paths that aren't in Versions, and why.
	Problems []api.AddedPath
	// Skipped lists the skipped folders with how many programs each hides.
	Skipped []api.SkippedFolder
}

// latest is the version used unless one is pinned: the newest of the first family.
func (f Found) latest() (Version, bool) {
	if len(f.Versions) == 0 {
		return Version{}, false
	}
	return f.Versions[0], true
}

// Status is the compiler or interpreter a run uses.
type Status struct {
	Available bool
	Command   []string // what runs, e.g. ["/usr/bin/python3.14"]
	Version   string   // first line of its version output
	// Program is the program used, or the usual one ("g++") when none was found.
	Program string
	// Pinned: the version picked in the top bar is used. PinMissing: one was picked but
	// isn't there any more, so the latest is used.
	Pinned, PinMissing bool
	Found              Found
}
