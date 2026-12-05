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
			Toolchain: Toolchain{
				Usual: "gcc",
				Programs: []Program{
					{Name: `gcc`, Family: "GCC"},
					{Name: `gcc-\d+`, Family: "GCC"},
					{Name: `clang`, Family: "Clang"},
					{Name: `clang-\d+`, Family: "Clang"},
				},
				VersionArgs: versionFlag,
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
			Toolchain: Toolchain{
				Usual: "g++",
				Programs: []Program{
					{Name: `g\+\+`, Family: "GCC"},
					{Name: `g\+\+-\d+`, Family: "GCC"},
					{Name: `clang\+\+`, Family: "Clang"},
					{Name: `clang\+\+-\d+`, Family: "Clang"},
				},
				VersionArgs: versionFlag,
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
			Toolchain: Toolchain{
				Usual: "python3",
				Programs: []Program{
					{Name: `python3\.\d+`},
					{Name: `python3`},
					{Name: `python`},
					{Name: `pypy3(\.\d+)?`, Family: "PyPy"},
				},
				Dirs: []string{
					"~/.pyenv/versions/*/bin",
					"~/.local/share/uv/python/*/bin",
					"~/.local/share/mise/installs/python/*/bin",
					"~/.asdf/installs/python/*/bin",
				},
				VersionArgs: versionFlag,
				MinMajor:    3,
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
			ToolNoun: "Node.js",
			Toolchain: Toolchain{
				Usual: "node",
				Programs: []Program{
					{Name: `node`},
					{Name: `nodejs`},
				},
				Dirs: []string{
					"~/.nvm/versions/node/*/bin",
					"~/.local/share/fnm/node-versions/*/installation/bin",
					"~/.volta/tools/image/node/*/bin",
					"~/.local/share/mise/installs/node/*/bin",
					"~/.asdf/installs/nodejs/*/bin",
				},
				VersionArgs: versionFlag,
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
			ToolNoun:            "JDK", // single-file mode needs the compiler, which a bare Java runtime lacks
			Toolchain: Toolchain{
				Usual: "java",
				Programs: []Program{
					{Name: `java`},
				},
				Dirs: []string{
					"/usr/lib/jvm/*/bin",
					"/opt/*/bin",
					"~/.sdkman/candidates/java/*/bin",
					"~/.jdks/*/bin",
					"~/.local/share/mise/installs/java/*/bin",
					"~/.asdf/installs/java/*/bin",
				},
				VersionArgs: versionFlag,
				MinMajor:    11, // single-file source mode
				Needs:       "javac",
			},
		},
	}
}
