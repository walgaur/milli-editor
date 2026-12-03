package language

var versionFlag = []string{"--version"}

// outputHelper controls how C/C++ stdout is buffered. When stdout is a pipe (not a terminal),
// C stdio buffers 4 KB before writing, so output would only show up at exit:
//   - every run: line-buffered stdout, so output streams line by line (cheap: stdio only);
//   - interactive runs: unbuffered, so prompts printed without a newline (printf("n: ");
//     scanf(...)) appear before the program waits, also for C++ with sync_with_stdio(false).
//
// Both sources are valid C and C++.
var outputHelper = &HelperFile{
	Name: "milli_output_helper",
	Content: `/* Added by milli: line-buffered stdout, so output streams line by line. */
#include <stdio.h>
__attribute__((constructor)) static void milli_line_buffered(void) { setvbuf(stdout, NULL, _IOLBF, BUFSIZ); }
`,
	InteractiveContent: `/* Added by milli to interactive runs: unbuffered output so prompts appear at once. */
#include <stdio.h>
#ifdef __cplusplus
#include <iostream>
namespace {
struct MilliUnbuffered {
  MilliUnbuffered() {
    setvbuf(stdout, NULL, _IONBF, 0);
    std::cout.setf(std::ios::unitbuf); /* also covers sync_with_stdio(false) */
  }
} milli_unbuffered;
}
#else
__attribute__((constructor)) static void milli_unbuffered(void) { setvbuf(stdout, NULL, _IONBF, 0); }
#endif
`,
}

// Definitions returns every built-in language definition.
// This is the single place where languages are described.
func Definitions() []Definition {
	return []Definition{
		{
			ID:           "c",
			Name:         "C",
			Extensions:   []string{".c", ".h"},
			MonacoID:     "c",
			Kind:         Compiled,
			DefaultFlags: "-std=c17 -O2 -Wall",
			Compile:      []string{PlaceholderTool, PlaceholderFlags, "-x", "c", PlaceholderSrc, PlaceholderHelper, "-o", PlaceholderOut},
			Run:          []string{PlaceholderOut},
			Helper:       outputHelper,
			Detect: []Candidate{
				{Command: []string{"gcc"}, VersionArgs: versionFlag},
			},
			Install: []InstallRecipe{
				{Manager: "dnf", Command: []string{"dnf", "install", "-y", "gcc"}},
				{Manager: "apt", Command: []string{"apt-get", "install", "-y", "gcc"}},
				{Manager: "pacman", Command: []string{"pacman", "-S", "--needed", "gcc"}},
				{Manager: "zypper", Command: []string{"zypper", "install", "-y", "gcc"}},
			},
		},
		{
			ID:           "cpp",
			Name:         "C++",
			Extensions:   []string{".cpp", ".cc", ".cxx", ".c++", ".hpp", ".hh", ".hxx"},
			MonacoID:     "cpp",
			Kind:         Compiled,
			DefaultFlags: "-std=c++17 -O2 -Wall",
			Compile:      []string{PlaceholderTool, PlaceholderFlags, "-x", "c++", PlaceholderSrc, PlaceholderHelper, "-o", PlaceholderOut},
			Run:          []string{PlaceholderOut},
			Helper:       outputHelper,
			Detect: []Candidate{
				{Command: []string{"g++"}, VersionArgs: versionFlag},
			},
			Install: []InstallRecipe{
				{Manager: "dnf", Command: []string{"dnf", "install", "-y", "gcc-c++"}},
				{Manager: "apt", Command: []string{"apt-get", "install", "-y", "g++"}},
				{Manager: "pacman", Command: []string{"pacman", "-S", "--needed", "gcc"}},
				{Manager: "zypper", Command: []string{"zypper", "install", "-y", "gcc-c++"}},
			},
		},
		{
			ID:           "python",
			Name:         "Python",
			Extensions:   []string{".py", ".pyw"},
			MonacoID:     "python",
			Kind:         Interpreted,
			DefaultFlags: "",
			Run:          []string{PlaceholderTool, PlaceholderFlags, PlaceholderSrc},
			// Unbuffered output so a stopped or killed program still shows what it printed.
			Env: []string{"PYTHONUNBUFFERED=1", "PYTHONDONTWRITEBYTECODE=1"},
			Detect: []Candidate{
				{Command: []string{"python3"}, VersionArgs: versionFlag},
				{Command: []string{"python"}, VersionArgs: versionFlag},
			},
			Install: []InstallRecipe{
				{Manager: "dnf", Command: []string{"dnf", "install", "-y", "python3"}},
				{Manager: "apt", Command: []string{"apt-get", "install", "-y", "python3"}},
				{Manager: "pacman", Command: []string{"pacman", "-S", "--needed", "python"}},
				{Manager: "zypper", Command: []string{"zypper", "install", "-y", "python3"}},
			},
		},
		{
			ID:           "javascript",
			Name:         "JavaScript",
			Extensions:   []string{".js", ".mjs", ".cjs"},
			MonacoID:     "javascript",
			Kind:         Interpreted,
			DefaultFlags: "",
			Run:          []string{PlaceholderTool, PlaceholderFlags, PlaceholderSrc},
			// Debian and Ubuntu used to name the binary nodejs.
			Detect: []Candidate{
				{Command: []string{"node"}, VersionArgs: versionFlag},
				{Command: []string{"nodejs"}, VersionArgs: versionFlag},
			},
			Install: []InstallRecipe{
				{Manager: "dnf", Command: []string{"dnf", "install", "-y", "nodejs"}},
				{Manager: "apt", Command: []string{"apt-get", "install", "-y", "nodejs"}},
				{Manager: "pacman", Command: []string{"pacman", "-S", "--needed", "nodejs"}},
				{Manager: "zypper", Command: []string{"zypper", "install", "-y", "nodejs-default"}},
			},
		},
		{
			ID:           "java",
			Name:         "Java",
			Extensions:   []string{".java"},
			MonacoID:     "java",
			Kind:         Interpreted,
			DefaultFlags: "",
			// Single-file source mode (Java 11+): compiled in memory and run, no class files.
			// The file name needn't match the class, and Java 25's `void main()` works.
			Run:                 []string{PlaceholderTool, PlaceholderFlags, PlaceholderSrc},
			CompileFailedMarker: "error: compilation failed",
			Detect: []Candidate{
				{Command: []string{"java"}, VersionArgs: versionFlag},
			},
			// The full JDK: single-file mode needs the compiler, which a bare JRE lacks.
			Install: []InstallRecipe{
				{Manager: "dnf", Command: []string{"dnf", "install", "-y", "java-devel"}},
				{Manager: "apt", Command: []string{"apt-get", "install", "-y", "default-jdk"}},
				{Manager: "pacman", Command: []string{"pacman", "-S", "--needed", "jdk-openjdk"}},
				{Manager: "zypper", Command: []string{"zypper", "install", "-y", "java-devel"}},
			},
		},
	}
}
