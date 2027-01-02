package api

// Language is one entry of GET /languages.
type Language struct {
	ID           string       `json:"id"`
	Name         string       `json:"name"`
	Extensions   []string     `json:"extensions"`
	Kind         LanguageKind `json:"kind"`
	DefaultFlags string       `json:"defaultFlags"`
	// Starter is the code a new file starts with; {name} in it is the file's name without
	// its extension.
	Starter   string `json:"starter"`
	Available bool   `json:"available"`
	Version   string `json:"version"` // first line of the version output; "" when unavailable
	// Program is the compiler/interpreter a run uses, or the usual one ("g++") when none
	// was found.
	Program string `json:"program"`
	// DefaultProgram is the usual program for the language ("g++").
	DefaultProgram string `json:"defaultProgram"`
	// Versions are the compilers/interpreters found, with the user's added paths: the
	// usual family first (GCC before Clang), newest first. The first is "Latest".
	Versions []LanguageVersion `json:"versions"`
	// Selected is the id of the version a run uses ("" when none was found).
	Selected string `json:"selected"`
	// PinMissing: the version picked in the top bar isn't there any more; Latest is used.
	PinMissing bool `json:"pinMissing"`
	// AddedPaths are the user's paths in the order set, each with why it isn't listed ("" if it is).
	AddedPaths []AddedPath `json:"addedPaths"`
	// Skipped are the folders skipped, in the order set, each with how many it hides.
	Skipped []SkippedFolder `json:"skipped"`
}

// LanguageKind tells whether a language has a build step.
type LanguageKind string

// Language kinds.
const (
	Compiled    LanguageKind = "compiled"
	Interpreted LanguageKind = "interpreted"
)

// SkippedFolder is one of the folders a language skips, with how many programs it hides.
type SkippedFolder struct {
	Path   string `json:"path"`
	Hidden int    `json:"hidden"`
}

// LanguageVersion is one compiler or interpreter found for a language.
type LanguageVersion struct {
	// ID is the program's path; settings' program pins it.
	ID string `json:"id"`
	// Program is the path for display, with the home folder as "~".
	Program string `json:"program"`
	// Label is how it is shown: "3.14.0", or "GCC 14.2.0" / "Clang 19.1.7" / "PyPy 3.10.14".
	Label string `json:"label"`
	// Line is the first line of its version output.
	Line  string `json:"line"`
	Added bool   `json:"added"` // one of the user's paths
	// AddedAs is the user's path as typed in Settings, when Added.
	AddedAs string `json:"addedAs,omitempty"`
}

// AddedPath is one of the user's paths for a language, with why it isn't listed.
type AddedPath struct {
	Path    string `json:"path"`
	Problem string `json:"problem,omitempty"` // "" when it is listed
}
