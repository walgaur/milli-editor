package runner

import (
	"context"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"milli/internal/api"
	"milli/internal/language"
	"milli/internal/process"
	"milli/internal/settings"
	"milli/internal/toolchain"
)

const javaSum = "import java.util.*;\nclass Node { int v; }\npublic class Main {\n  public static void main(String[] a) {\n" +
	"    Scanner in = new Scanner(System.in);\n    System.out.println(in.nextInt() + in.nextInt());\n  }\n}\n"

// caseSink also keeps each case's result.
type caseSink struct {
	bufferSink
	results []api.RunResult
	phases  []api.RunPhase
}

func (c *caseSink) CaseResult(_ int, res api.RunResult) { c.results = append(c.results, res) }
func (c *caseSink) Phase(p api.RunPhase)                { c.phases = append(c.phases, p) }

// Java is compiled once for all the cases; a compile error is one compile error, not a
// failure per case; and the same code again isn't compiled at all.
func TestJavaCompilesOnce(t *testing.T) {
	requireToolchain(t, "java")
	r := newTestRunner(t, nil)
	r.builds = &buildCache{dir: t.TempDir()}
	run := func(code string) (api.RunResult, *caseSink) {
		sink := &caseSink{}
		return r.Run(context.Background(), Request{FileName: "two-sum.java", Content: code, Cases: []string{"1 2", "3 4", "x"}}, sink), sink
	}

	res, sink := run(javaSum)
	if res.Status != api.StatusSuccess || res.CompileTimeMs == nil || res.BuildReused {
		t.Fatalf("result: %+v", res)
	}
	if !slices.Equal(sink.phases, []api.RunPhase{api.PhaseCompiling, api.PhaseRunning}) {
		t.Errorf("phases: %v", sink.phases)
	}
	if out := sink.String(StreamStdout); out != "3\n7\n" || len(sink.results) != 3 {
		t.Fatalf("cases: %q %+v", out, sink.results)
	}
	if s := sink.results[2]; s.Status != api.StatusRuntimeError {
		t.Errorf("bad input: %+v", s)
	}
	// The file is Main.java for javac and in the class; you see your own name.
	if e := sink.String(StreamStderr); !strings.Contains(e, "Main.main(two-sum.java:6)") {
		t.Errorf("stack trace: %s", e)
	}

	if res, sink = run(javaSum); res.Status != api.StatusSuccess || !res.BuildReused || sink.String(StreamStdout) != "3\n7\n" {
		t.Fatalf("again: %+v %q", res, sink.String(StreamStdout))
	}

	res, sink = run(strings.Replace(javaSum, "in.nextInt());", "in.nextInt())", 1))
	if res.Status != api.StatusCompileError || len(sink.results) != 0 {
		t.Fatalf("compile error: %+v, %d cases ran", res, len(sink.results))
	}
	if out := sink.String(StreamCompile); !strings.HasPrefix(out, "two-sum.java:6: error: ';' expected") {
		t.Errorf("compiler output: %s", out)
	}
	assertTempEmpty(t, r)
}

// What `java File.java` could do still works.
func TestJavaDirect(t *testing.T) {
	requireToolchain(t, "java")
	t.Run("two public classes", func(t *testing.T) {
		res := runBuffered(newTestRunner(t, nil), context.Background(), Request{FileName: "x.java",
			Content: "public class A { public static void main(String[] a) { System.out.print(B.V); } }\npublic class B { static int V = 7; }\n"})
		if res.Status != api.StatusSuccess || res.Stdout != "7" {
			t.Fatalf("%+v", res)
		}
	})
	t.Run("a class path in the flags", func(t *testing.T) {
		r := newTestRunner(t, func(s *api.Settings) {
			s.Languages["java"] = api.LanguageSettings{Flags: "-Xss2m -cp /nowhere.jar"}
		})
		res := runBuffered(r, context.Background(), Request{FileName: "x.java", Content: javaSum, Stdin: "1 2",
			Language: "java"})
		// Java before 22 starts the first class only (here Node, without a main).
		if res.CompileTimeMs != nil || (res.Status == api.StatusSuccess && res.Stdout != "3\n") {
			t.Fatalf("%+v", res)
		}
	})
	t.Run("flags for the program only", func(t *testing.T) {
		r := newTestRunner(t, func(s *api.Settings) {
			s.Languages["java"] = api.LanguageSettings{Flags: "-Dx=hello"}
		})
		res := runBuffered(r, context.Background(), Request{FileName: "x.java",
			Content: "class M { public static void main(String[] a) { System.out.print(System.getProperty(\"x\")); } }"})
		if res.Status != api.StatusSuccess || res.CompileTimeMs == nil || res.Stdout != "hello" {
			t.Fatalf("%+v", res)
		}
	})
}

// Java may use most of the memory limit, not the quarter it would take for itself; a heap
// size in the flags still counts.
func TestJavaMemoryLimit(t *testing.T) {
	requireToolchain(t, "java")
	// It holds as many MB as it's told to, then says so.
	const hold = `public class Main { public static void main(String[] a) {
		int mb = new java.util.Scanner(System.in).nextInt();
		byte[][] held = new byte[mb * 10][];
		for (int i = 0; i < held.length; i++) { held[i] = new byte[100_000]; java.util.Arrays.fill(held[i], (byte) 1); }
		System.out.print(held.length / 10);
	} }`
	for _, tt := range []struct {
		name, flags, mb string
		limit           int
		direct, fits    bool
	}{
		{"half the limit", "", "500", 1024, false, true},
		{"half the limit, straight from the source", "--add-modules java.base", "500", 1024, true, true},
		{"more than the limit", "", "1100", 1024, false, false},
		{"a heap of the user's", "-Xmx200m", "500", 1024, false, false},
		{"a start size of the user's", "-Xms800m", "500", 1024, false, true},
		{"a small limit", "", "20", 128, false, true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			r := newTestRunner(t, func(s *api.Settings) {
				s.Limits.MemoryLimitMB = tt.limit
				s.Languages["java"] = api.LanguageSettings{Flags: tt.flags}
			})
			res := runBuffered(r, context.Background(), Request{FileName: "Main.java", Content: hold, Stdin: tt.mb})
			if (res.CompileTimeMs == nil) != tt.direct {
				t.Errorf("direct: want %v: %+v", tt.direct, res)
			}
			if tt.fits && (res.Status != api.StatusSuccess || res.Stdout != tt.mb) {
				t.Errorf("it should fit: %+v", res)
			}
			// Java says so itself, with the line: it isn't killed.
			if !tt.fits && (res.Status != api.StatusRuntimeError || !strings.Contains(res.Stderr, "OutOfMemoryError")) {
				t.Errorf("it shouldn't fit: %+v", res)
			}
		})
	}
}

// runnerFor is a runner with one language of the test's own.
func runnerFor(t *testing.T, def language.Definition) *Runner {
	t.Helper()
	langs, err := language.NewRegistry([]language.Definition{def})
	if err != nil {
		t.Fatal(err)
	}
	r, err := New(Config{
		Languages:  langs,
		Detector:   toolchain.NewDetector(time.Minute),
		Settings:   staticSettings{settings.Defaults(langs.DefaultFlags())},
		Process:    process.NewRunner(process.Options{}),
		TempRoot:   filepath.Join(t.TempDir(), "runs"),
		BuildCache: t.TempDir(),
	})
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func TestGo(t *testing.T) {
	requireToolchain(t, "go")
	r := newTestRunner(t, func(s *api.Settings) { s.Limits.MemoryLimitMB = 512 })
	run := func(name, code string, cases ...string) api.RunResult {
		return runBuffered(r, context.Background(), Request{FileName: name, Content: code, Stdin: "1 2", Cases: cases})
	}
	code := "package main\n\nimport \"fmt\"\n\nfunc main() {\n\tvar a, b int\n\tfmt.Scan(&a, &b)\n\tfmt.Println(a + b)\n}\n"
	if res := run("sum.go", code, "1 2", "3 4"); res.Status != api.StatusSuccess || res.CompileTimeMs == nil || res.Stdout != "3\n7\n" {
		t.Fatalf("cases: %+v", res)
	}
	// Names go build leaves out run too, and you see your own.
	for _, name := range []string{"sum_test.go", "_sum.go", "x_windows.go", "two sum.go"} {
		if res := run(name, code); res.Status != api.StatusSuccess || res.Stdout != "3\n" {
			t.Errorf("%s: %+v", name, res)
		}
	}
	bad := run("sum_test.go", strings.Replace(code, "a + b", "a + c", 1))
	if bad.Status != api.StatusCompileError || !strings.Contains(bad.CompileOutput, "./sum_test.go:8:18: undefined: c") {
		t.Errorf("compile error: %+v", bad)
	}
	panics := run("sum_test.go", "package main\n\nfunc main() {\n\tvar a []int\n\t_ = a[3]\n}\n")
	if panics.Status != api.StatusRuntimeError || !strings.Contains(panics.Stderr, "index out of range") || !strings.Contains(panics.Stderr, "\tsum_test.go:5") {
		t.Errorf("panic: %+v", panics)
	}
	if res := run("lib.go", "package lib\n"); res.Status != api.StatusCompileError || !strings.Contains(res.CompileOutput, "main package") {
		t.Errorf("not package main: %+v", res)
	}
}

// A build of several steps (compile, then link): it stops at the step that fails, and what
// is kept shows your file's name in its warnings, not a run's folder.
func TestBuildSteps(t *testing.T) {
	requireToolchain(t, "c")
	c, _ := language.MustDefault().Get("c")
	r := runnerFor(t, language.Definition{ID: "c2", Name: "C in steps", Extensions: []string{".c"}, DefaultFlags: "-Wall",
		Build: [][]string{
			{language.PlaceholderTool, language.PlaceholderFlags, "-c", language.PlaceholderSrc, "-o", "part.o"},
			{language.PlaceholderTool, "part.o", "-o", language.PlaceholderOut},
		},
		Run:       []string{language.PlaceholderOut},
		Toolchain: c.Toolchain})
	run := func(code string) api.RunResult {
		return runBuffered(r, context.Background(), Request{FileName: "a.c", Content: code})
	}
	code := "#include <stdio.h>\nint main(void){ int unused; puts(\"ok\"); return 0; }\n"
	for _, reused := range []bool{false, true} {
		res := run(code)
		if res.Status != api.StatusSuccess || res.Stdout != "ok\n" || res.BuildReused != reused {
			t.Fatalf("reused %v: %+v", reused, res)
		}
		if !strings.Contains(res.CompileOutput, "unused") || strings.Contains(res.CompileOutput, r.root.dir) {
			t.Errorf("reused %v, warnings: %s", reused, res.CompileOutput)
		}
	}
	if res := run("int f(void);\nint main(void){ return f(); }\n"); res.Status != api.StatusCompileError || !strings.Contains(res.CompileOutput, "undefined reference") {
		t.Fatalf("link error: %+v", res)
	}
	if res := run("int main(void){ return x; }\n"); res.Status != api.StatusCompileError || strings.Contains(res.CompileOutput, "part.o") {
		t.Fatalf("the link step ran after a failed compile: %+v", res)
	}
}

// -lm in the flags works where the linker takes only the libraries needed so far (Ubuntu).
func TestLibraryFlags(t *testing.T) {
	requireToolchain(t, "c")
	r := newTestRunner(t, func(s *api.Settings) {
		s.Languages["c"] = api.LanguageSettings{Flags: "-O0 -Wl,--as-needed -lm"}
	})
	res := runBuffered(r, context.Background(), Request{FileName: "a.c", Stdin: "2",
		Content: "#include <math.h>\n#include <stdio.h>\nint main(void){ double x; scanf(\"%lf\", &x); printf(\"%.3f\\n\", sqrt(x) + sin(x)); return 0; }\n"})
	if res.Status != api.StatusSuccess || res.Stdout != "2.324\n" {
		t.Fatalf("%+v", res)
	}
}

// The code a new file starts with runs as it is: it prints Hello, without a warning.
func TestStarters(t *testing.T) {
	for _, def := range language.Definitions() {
		t.Run(def.ID, func(t *testing.T) {
			requireToolchain(t, def.ID)
			res := runBuffered(newTestRunner(t, nil), context.Background(), Request{FileName: "Main" + def.Extensions[0],
				Content: strings.ReplaceAll(def.Starter, "{name}", "Main")})
			if res.Status != api.StatusSuccess || res.Stdout != "Hello\n" || res.CompileOutput+res.Stderr != "" {
				t.Fatalf("%+v", res)
			}
		})
	}
}
