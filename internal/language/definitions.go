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
			DefaultFlags: "-std=c17 -O2 -Wall",
			Starter:      "#include <stdio.h>\n\nint main(void) {\n    printf(\"Hello\\n\");\n    return 0;\n}\n",
			Build:        [][]string{{PlaceholderTool, PlaceholderFlags, "-x", "c", PlaceholderSrc, PlaceholderHelper, PlaceholderLibs, "-o", PlaceholderOut}},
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
			DefaultFlags: "-std=c++17 -O2 -Wall",
			Starter:      "#include <bits/stdc++.h>\nusing namespace std;\n\nint main() {\n    cout << \"Hello\\n\";\n    return 0;\n}\n",
			Build:        [][]string{{PlaceholderTool, PlaceholderFlags, "-x", "c++", PlaceholderSrc, PlaceholderHelper, PlaceholderLibs, "-o", PlaceholderOut}},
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
			DefaultFlags: "",
			Starter:      "print(\"Hello\")\n",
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
				MinVersion:  "3",
			},
		},
		{
			ID:           "javascript",
			Name:         "JavaScript",
			Extensions:   []string{".js", ".mjs", ".cjs"},
			DefaultFlags: "",
			Starter:      "console.log(\"Hello\");\n",
			Run:          []string{PlaceholderTool, PlaceholderFlags, PlaceholderSrc},
			ToolNoun:     "Node.js",
			Toolchain: Toolchain{
				Usual: "node",
				Programs: []Program{
					{Name: `node`},
					{Name: `nodejs`}, // Debian and Ubuntu used to name it so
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
			DefaultFlags: "",
			Starter:      "public class {name} {\n    public static void main(String[] args) {\n        System.out.println(\"Hello\");\n    }\n}\n",
			// Compiled once, then run (once per test case). The messages are the ones
			// `java File.java` gives. The flags are for java (-Xss512m, -ea), not javac.
			Build: [][]string{{Sibling("javac"), "-proc:none", "-Xdiags:verbose", "-Xlint:deprecation", "-Xlint:unchecked",
				"-d", PlaceholderOut, PlaceholderSrc}},
			Run:     []string{PlaceholderTool, PlaceholderMemory, PlaceholderFlags, "-cp", PlaceholderOut, PlaceholderEntry},
			Prepare: javaSource,
			Memory:  javaMemory,
			// Single-file source mode (Java 11+), for flags that both the compiler and the
			// program need, in different ways: java sorts them out itself.
			Direct: &Direct{
				Flags: []string{"-cp", "-classpath", "--class-path", "-p", "--module-path", "--upgrade-module-path", "--add-modules",
					"--limit-modules", "--add-exports", "--patch-module", "--enable-preview", "--source"},
				Env:                 []string{"CLASSPATH"},
				Run:                 []string{PlaceholderTool, PlaceholderMemory, PlaceholderFlags, PlaceholderSrc},
				CompileFailedMarker: "error: compilation failed",
			},
			ToolNoun: "JDK", // it needs the compiler, which a bare Java runtime lacks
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
				MinVersion:  "11", // single-file source mode
				Needs:       []string{"javac"},
			},
		},
		{
			ID:           "go",
			Name:         "Go",
			Extensions:   []string{".go"},
			DefaultFlags: "",
			Starter:      "package main\n\nimport \"fmt\"\n\nfunc main() {\n\tfmt.Println(\"Hello\")\n}\n",
			// -buildmode=exe: a file that isn't `package main` is an error (otherwise it builds
			// something that can't run). The flags are go build's (-race, -gcflags=-m).
			Build:   [][]string{{PlaceholderTool, "build", "-buildmode=exe", PlaceholderFlags, "-o", PlaceholderOut, PlaceholderSrc}},
			Run:     []string{PlaceholderOut},
			Prepare: goSource,
			Toolchain: Toolchain{
				Usual: "go",
				Programs: []Program{
					{Name: `go`},
				},
				Dirs: []string{
					"/usr/local/go/bin",
					"/usr/lib/go-*/bin", // Debian and Ubuntu: golang-1.23-go
					"~/sdk/go*/bin",     // golang.org/dl
					"~/.local/share/mise/installs/go/*/bin",
					"~/.asdf/installs/golang/*/go/bin",
					"~/.goenv/versions/*/bin",
					"~/.gvm/gos/*/bin",
				},
				VersionArgs:    []string{"version"},
				VersionPattern: `^go version go(\d+(?:\.\d+)*(?:(?:rc|beta)\d+)?)`,
			},
		},
	}
}
