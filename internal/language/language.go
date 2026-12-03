// Package language holds the declarative language definitions and the registry
// through which the rest of milli obtains language information.
package language

// Kind tells whether a language needs a compile step.
type Kind string

// Language kinds.
const (
	Compiled    Kind = "compiled"
	Interpreted Kind = "interpreted"
)

// Template placeholders. Command templates are argument arrays, never shell strings.
const (
	// PlaceholderTool expands to the detected toolchain command (e.g. "g++" or "py", "-3").
	PlaceholderTool = "{tool}"
	// PlaceholderFlags expands to zero or more arguments parsed from the user's flags string.
	PlaceholderFlags = "{flags}"
	// PlaceholderSrc expands to the path of the source file in the temp run dir.
	PlaceholderSrc = "{src}"
	// PlaceholderOut expands to the path of the output executable.
	PlaceholderOut = "{out}"
	// PlaceholderHelper expands to the path of the language's Helper source (nothing if the
	// language has none).
	PlaceholderHelper = "{helper}"
)

// HelperFile is a small extra source compiled into the program (a separate translation
// unit: the user's file is compiled exactly as written).
type HelperFile struct {
	Name string
	// Content is used for every run.
	Content string
	// InteractiveContent replaces Content when the run is interactive ("" = use Content).
	InteractiveContent string
}

// For returns the helper source for a run.
func (h HelperFile) For(interactive bool) string {
	if interactive && h.InteractiveContent != "" {
		return h.InteractiveContent
	}
	return h.Content
}

// Candidate is one way of invoking a toolchain, tried in order during detection.
type Candidate struct {
	// Command is the base invocation, e.g. ["python3"].
	Command []string
	// VersionArgs are appended to Command to print the version, e.g. ["--version"].
	VersionArgs []string
}

// InstallRecipe is a package-manager command that installs the toolchain.
type InstallRecipe struct {
	// Manager is a package manager id: dnf, apt, pacman, zypper.
	Manager string
	// Command is the full command (without sudo; the installer adds it where needed).
	Command []string
}

// Definition declaratively describes one language. Adding a language means adding one
// Definition to definitions.go (plus its Monaco grammar and icon on the frontend).
type Definition struct {
	ID           string
	Name         string
	Extensions   []string
	MonacoID     string
	Kind         Kind
	DefaultFlags string
	// Compile is the compile command template (compiled languages only).
	Compile []string
	// Run is the run command template.
	Run []string
	// Env holds extra KEY=VALUE environment variables for compile and run steps.
	Env []string
	// Helper is compiled into every run via {helper}; nil if not needed.
	Helper *HelperFile
	// CompileFailedMarker is for languages that compile in memory as the run starts (e.g.
	// `java File.java`): a failed run whose stderr ends with this line is reported as a
	// compile error rather than a runtime error. "" for the others.
	CompileFailedMarker string
	// Detect lists toolchain candidates in priority order.
	Detect []Candidate
	// Install lists install recipes; the first one whose manager is available is used.
	Install []InstallRecipe
}

// Compiled reports whether the language has a compile step.
func (d Definition) Compiled() bool { return d.Kind == Compiled }
