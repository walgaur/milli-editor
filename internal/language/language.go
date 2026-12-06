// Package language holds the declarative language definitions (definitions.go) and the
// registry through which the rest of Milli gets them. It has no other dependencies and
// touches nothing on disk.
package language

import "regexp"

// Kind tells whether a language needs a compile step.
type Kind string

// Language kinds.
const (
	Compiled    Kind = "compiled"
	Interpreted Kind = "interpreted"
)

// Template placeholders. Command templates are argument arrays, never shell strings.
const (
	// PlaceholderTool expands to the compiler or interpreter chosen (e.g. "/usr/bin/g++").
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

// Toolchain says how to find a language's compilers or interpreters. Milli lists every one
// it finds (several Pythons, GCC and Clang, …): on PATH by program name, and in the usual
// install folders of version managers.
type Toolchain struct {
	// Usual is the program named when none is found ("g++").
	Usual string
	// Programs are the program names to look for, in order of preference.
	Programs []Program
	// Dirs are more folders to look in, as globs ("/usr/lib/jvm/*/bin"); "~/" is home.
	Dirs []string
	// VersionArgs make a program print its version (["--version"]).
	VersionArgs []string
	// MinMajor skips older versions (Python 2, Java before 11); 0 accepts any.
	MinMajor int
	// Needs is a program that must sit next to it ("javac": a Java runtime alone can't run
	// .java files).
	Needs string
}

// Program is a program name a toolchain may have.
type Program struct {
	// Name is a regular expression for the whole file name (`python3\.\d+`).
	Name string
	// Family names the implementation ("GCC", "Clang", "PyPy"), shown before the version;
	// "" for a language's own interpreter (Python, Node.js, Java show just the version).
	Family string

	re *regexp.Regexp // Name, compiled by NewRegistry
}

// Matches reports whether a file name is this program.
func (p Program) Matches(name string) bool {
	if p.re == nil { // not from a Registry
		return regexp.MustCompile(`^(?:` + p.Name + `)$`).MatchString(name)
	}
	return p.re.MatchString(name)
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
	// Toolchain says how to find its compilers or interpreters.
	Toolchain Toolchain
	// ToolNoun names what's missing when no toolchain is found, e.g. "JDK"; "" means
	// "<Name> compiler" or "<Name> interpreter".
	ToolNoun string
}

// Compiled reports whether the language has a compile step.
func (d Definition) Compiled() bool { return d.Kind == Compiled }
