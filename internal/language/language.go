// Package language holds the declarative language definitions (definitions.go) and the
// registry through which the rest of Milli gets them. It depends only on api and
// touches nothing on disk.
package language

import (
	"regexp"
	"slices"
	"strings"

	"milli/internal/api"
)

// Template placeholders. Command templates are argument arrays, never shell strings.
const (
	// PlaceholderTool expands to the compiler or interpreter chosen (e.g. "/usr/bin/g++").
	PlaceholderTool = "{tool}"
	// PlaceholderFlags expands to zero or more arguments parsed from the user's flags string.
	PlaceholderFlags = "{flags}"
	// PlaceholderLibs expands to the -l flags among the user's, again: a linker that takes
	// only what's needed so far (Ubuntu's default) wants libraries after the code using them.
	PlaceholderLibs = "{libs}"
	// PlaceholderSrc expands to the path of the source file in the temp run dir.
	PlaceholderSrc = "{src}"
	// PlaceholderOut expands to where the build puts its result: a file (an executable), or
	// a folder the compiler makes (Java's classes).
	PlaceholderOut = "{out}"
	// PlaceholderEntry expands to what the built program starts at, for languages that name
	// it (Java's main class); Prepare finds it.
	PlaceholderEntry = "{entry}"
	// PlaceholderHelper expands to the path of the language's Helper source (nothing if the
	// language has none).
	PlaceholderHelper = "{helper}"
	// PlaceholderMemory expands to the flags that tell the program the run's memory limit
	// (none, or several); Definition.Memory gives them.
	PlaceholderMemory = "{memory}"
)

// siblingPrefix starts "{tool:NAME}": the program NAME in the folder of the one chosen
// ("{tool:javac}" is the javac of the java picked). NAME must be in Toolchain.Needs.
const siblingPrefix = "{tool:"

// Sibling returns the placeholder for a program next to the one chosen.
func Sibling(name string) string { return siblingPrefix + name + "}" }

// siblingName is the NAME of a "{tool:NAME}" argument.
func siblingName(arg string) (string, bool) {
	rest, ok := strings.CutPrefix(arg, siblingPrefix)
	if !ok {
		return "", false
	}
	return strings.CutSuffix(rest, "}")
}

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
	// VersionPattern finds the version in the first line of that output, for programs that
	// don't print it as a word of its own: `go version go(\S+)`. Its first group is the
	// version. "" for the rest.
	VersionPattern string
	// MinVersion skips older versions ("3" for Python, "11" for Java, "22.18"); "" accepts any.
	MinVersion string
	// Needs are the programs that must sit next to it ("javac": a Java runtime alone can't
	// run .java files). Commands name them with Sibling.
	Needs []string

	versionRE *regexp.Regexp // VersionPattern, compiled by NewRegistry
}

// VersionText is the part of a version line to read the version from.
func (t Toolchain) VersionText(line string) string {
	re := t.versionRE
	if re == nil {
		if t.VersionPattern == "" {
			return line
		}
		re = regexp.MustCompile(t.VersionPattern) // not from a Registry
	}
	if m := re.FindStringSubmatch(line); len(m) > 1 {
		return m[1]
	}
	return ""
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
// Definition to definitions.go and its part of the page (web/src/languages.ts).
type Definition struct {
	ID           string
	Name         string
	Extensions   []string
	DefaultFlags string
	// Starter is the code a new file starts with: it runs as it is and prints Hello. Where
	// it says {name} it needs a class named after the file, which is then called Main,
	// Main2, … rather than scratch, scratch-2, ….
	Starter string
	// Build is the commands that make the program, in order (templates); none for a
	// language whose source runs as it is.
	Build [][]string
	// Run is the run command template.
	Run []string
	// Prepare looks at the source before a run, for languages whose build depends on what's
	// in it (Java: the file must be named after its public class). nil for the rest.
	Prepare func(fileName, content string) Source
	// Direct runs the source without building it, when the build can't do what's asked. nil
	// if there's no such way.
	Direct *Direct
	// Memory gives the flags for {memory}: how much of the run's memory limit (in MB) the
	// language's runtime may plan with, for one that decides that for itself when it starts.
	// flags and env are the user's, which may say so already. nil for the rest.
	Memory func(limitMB int, flags, env []string) []string
	// Env holds extra KEY=VALUE environment variables for build and run steps.
	Env []string
	// Helper is compiled into every run via {helper}; nil if not needed.
	Helper *HelperFile
	// Toolchain says how to find its compilers or interpreters.
	Toolchain Toolchain
	// ToolNoun names what's missing when no toolchain is found, e.g. "JDK"; "" means
	// "<Name> compiler" or "<Name> interpreter".
	ToolNoun string
}

// Source is how a source file goes into a run's folder.
type Source struct {
	FileName string
	Entry    string // for {entry}
	// Direct: the build can't take this source; use Definition.Direct.
	Direct bool
}

// Direct is a way to run a source without building it: `java File.java` compiles in memory
// as it starts. It's slower and says less, so it's only for what the build can't do.
type Direct struct {
	// Flags and Env ask for it: flags of the user's ("--enable-preview", also as
	// "--source=21") and environment variables that the build would have to understand.
	Flags []string
	Env   []string
	Run   []string
	// CompileFailedMarker: a failed run whose stderr ends with this line is a compile error,
	// not a runtime error.
	CompileFailedMarker string
}

// Plan is how one source is built and run.
type Plan struct {
	Source
	Build               [][]string
	Run                 []string
	CompileFailedMarker string // see Direct
}

// Plan decides how a source is built and run with the user's flags and the environment
// (KEY=VALUE).
func (d Definition) Plan(fileName, content string, flags, env []string) Plan {
	src := Source{FileName: fileName}
	if d.Prepare != nil {
		src = d.Prepare(fileName, content)
	}
	if d.Direct != nil && (src.Direct || d.Direct.wanted(flags, env)) {
		return Plan{Source: Source{FileName: fileName, Direct: true}, Run: d.Direct.Run, CompileFailedMarker: d.Direct.CompileFailedMarker}
	}
	return Plan{Source: src, Build: d.Build, Run: d.Run}
}

func (d *Direct) wanted(flags, env []string) bool {
	for _, f := range flags {
		name, _, _ := strings.Cut(f, "=")
		if slices.Contains(d.Flags, name) {
			return true
		}
	}
	for _, kv := range env {
		name, value, _ := strings.Cut(kv, "=")
		if value != "" && slices.Contains(d.Env, name) {
			return true
		}
	}
	return false
}

// Compiled reports whether the language has a build step.
func (d Definition) Compiled() bool { return len(d.Build) > 0 }

// Kind is api.Compiled or api.Interpreted.
func (d Definition) Kind() api.LanguageKind {
	if d.Compiled() {
		return api.Compiled
	}
	return api.Interpreted
}

// commands are all the command templates of the definition.
func (d Definition) commands() [][]string {
	all := append(slices.Clone(d.Build), d.Run)
	if d.Direct != nil {
		all = append(all, d.Direct.Run)
	}
	return all
}
