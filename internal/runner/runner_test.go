package runner

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"milli/internal/api"
	"milli/internal/language"
	"milli/internal/process"
	"milli/internal/settings"
	"milli/internal/testenv"
	"milli/internal/toolchain"
)

type staticSettings struct{ s api.Settings }

func (s staticSettings) Settings() (api.Settings, error) { return s.s, nil }

func newTestRunner(t *testing.T, mutate func(*api.Settings)) *Runner {
	t.Helper()
	langs := language.MustDefault()
	st := settings.Defaults(langs.DefaultFlags())
	st.Limits.MemoryLimitMB = 256
	if mutate != nil {
		mutate(&st)
	}
	r, err := New(Config{
		Languages: langs,
		Detector:  toolchain.NewDetector(time.Minute),
		Settings:  staticSettings{st},
		Process:   process.NewRunner(process.Options{}),
		TempRoot:  filepath.Join(t.TempDir(), "runs"),
	})
	if err != nil {
		t.Fatal(err)
	}
	return r
}

// requireToolchain skips a test that compiles and runs real programs when the language's
// toolchain is missing, or with -short (make test-short).
func requireToolchain(t *testing.T, id string) {
	t.Helper()
	if testing.Short() {
		t.Skip("-short: real programs aren't compiled and run")
	}
	def, _ := language.MustDefault().Get(id)
	if !toolchain.NewDetector(time.Minute).Resolve(context.Background(), def, api.LanguageSettings{}).Available {
		testenv.Need(t, id, id+" toolchain not installed")
	}
}

func TestRunValidation(t *testing.T) {
	r := newTestRunner(t, nil)
	tests := []struct {
		name string
		req  Request
		want api.RunStatus
	}{
		{"empty name", Request{FileName: ""}, api.StatusInvalidRequest},
		{"path in name", Request{FileName: "../x.c"}, api.StatusInvalidRequest},
		{"backslash in name", Request{FileName: `a\x.c`}, api.StatusInvalidRequest},
		{"unknown extension", Request{FileName: "notes.txt"}, api.StatusInvalidRequest},
		{"unknown language", Request{FileName: "a.c", Language: "cobol"}, api.StatusInvalidRequest},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := runBuffered(r, context.Background(), tt.req); got.Status != tt.want {
				t.Fatalf("status = %s (%s), want %s", got.Status, got.Message, tt.want)
			}
		})
	}
}

func TestRunCases(t *testing.T) {
	tests := []struct {
		name   string
		lang   string
		req    Request
		status api.RunStatus
		check  func(t *testing.T, res api.RunResult)
	}{
		{
			name: "c success", lang: "c", status: api.StatusSuccess,
			req: Request{FileName: "main.c", Content: "#include <stdio.h>\nint main(void){printf(\"hi\\n\");return 0;}\n"},
			check: func(t *testing.T, res api.RunResult) {
				if res.Stdout != "hi\n" || res.ExitCode == nil || *res.ExitCode != 0 || res.CompileTimeMs == nil || res.RunTimeMs == nil {
					t.Fatalf("unexpected result: %+v", res)
				}
			},
		},
		{
			name: "cpp stdin", lang: "cpp", status: api.StatusSuccess,
			req: Request{FileName: "a.cpp", Stdin: "3 4\n",
				Content: "#include <iostream>\nint main(){int a,b;std::cin>>a>>b;std::cout<<a+b<<'\\n';}\n"},
			check: func(t *testing.T, res api.RunResult) {
				if res.Stdout != "7\n" {
					t.Fatalf("stdout = %q", res.Stdout)
				}
			},
		},
		{
			name: "c file run as cpp via override", lang: "cpp", status: api.StatusSuccess,
			req: Request{FileName: "x.c", Language: "cpp", Content: "#include <iostream>\nint main(){std::cout<<\"ok\";}\n"},
			check: func(t *testing.T, res api.RunResult) {
				if res.Stdout != "ok" {
					t.Fatalf("stdout = %q", res.Stdout)
				}
			},
		},
		{
			name: "compile error strips temp path", lang: "c", status: api.StatusCompileError,
			req: Request{FileName: "bad.c", Content: "int main(void){ return x; }\n"},
			check: func(t *testing.T, res api.RunResult) {
				if !strings.Contains(res.CompileOutput, "bad.c:1") {
					t.Fatalf("compile output lacks file name: %q", res.CompileOutput)
				}
				if strings.Contains(res.CompileOutput, "milli-runs") || strings.Contains(res.CompileOutput, string(filepath.Separator)+"run-") {
					t.Fatalf("temp path not stripped: %q", res.CompileOutput)
				}
				if res.RunTimeMs != nil {
					t.Fatal("program should not have run")
				}
			},
		},
		{
			name: "runtime error exit code", lang: "c", status: api.StatusRuntimeError,
			req: Request{FileName: "e.c", Content: "#include <stdio.h>\nint main(void){fprintf(stderr,\"boom\");return 3;}\n"},
			check: func(t *testing.T, res api.RunResult) {
				if res.ExitCode == nil || *res.ExitCode != 3 || res.Stderr != "boom" {
					t.Fatalf("unexpected result: %+v", res)
				}
			},
		},
		{
			name: "sibling include fails", lang: "c", status: api.StatusCompileError,
			req: Request{FileName: "inc.c", Content: "#include \"sibling.h\"\nint main(void){return 0;}\n"},
		},
		{
			name: "python success with stdin", lang: "python", status: api.StatusSuccess,
			req: Request{FileName: "s.py", Stdin: "world\n", Content: "print('hello', input())\n"},
			check: func(t *testing.T, res api.RunResult) {
				if res.Stdout != "hello world\n" || res.CompileTimeMs != nil {
					t.Fatalf("unexpected result: %+v", res)
				}
			},
		},
		{
			name: "python sibling import fails", lang: "python", status: api.StatusRuntimeError,
			req: Request{FileName: "imp.py", Content: "import sibling_module_xyz\n"},
			check: func(t *testing.T, res api.RunResult) {
				if !strings.Contains(res.Stderr, "ModuleNotFoundError") {
					t.Fatalf("stderr = %q", res.Stderr)
				}
			},
		},
		{
			name: "python traceback shows only file name", lang: "python", status: api.StatusRuntimeError,
			req: Request{FileName: "tb.py", Content: "raise ValueError('x')\n"},
			check: func(t *testing.T, res api.RunResult) {
				if !strings.Contains(res.Stderr, `File "tb.py"`) {
					t.Fatalf("stderr = %q", res.Stderr)
				}
			},
		},
		{
			name: "javascript success with stdin", lang: "javascript", status: api.StatusSuccess,
			req: Request{FileName: "s.js", Stdin: "3 4\n", Content: "const [a, b] = require('fs').readFileSync(0, 'utf8').trim().split(' ').map(Number);\nconsole.log(a + b);\n"},
			check: func(t *testing.T, res api.RunResult) {
				if res.Stdout != "7\n" || res.CompileTimeMs != nil {
					t.Fatalf("unexpected result: %+v", res)
				}
			},
		},
		{
			name: "javascript module syntax", lang: "javascript", status: api.StatusSuccess,
			req: Request{FileName: "m.mjs", Content: "import { EOL } from 'node:os';\nprocess.stdout.write('ok' + EOL);\n"},
			check: func(t *testing.T, res api.RunResult) {
				if res.Stdout != "ok\n" {
					t.Fatalf("stdout = %q", res.Stdout)
				}
			},
		},
		{
			name: "javascript error shows only file name", lang: "javascript", status: api.StatusRuntimeError,
			req: Request{FileName: "err.js", Content: "throw new Error('boom');\n"},
			check: func(t *testing.T, res api.RunResult) {
				if !strings.Contains(res.Stderr, "err.js:1") || !strings.Contains(res.Stderr, "Error: boom") {
					t.Fatalf("stderr = %q", res.Stderr)
				}
				if strings.Contains(res.Stderr, "milli-runs") {
					t.Fatalf("temp path not stripped: %q", res.Stderr)
				}
			},
		},
		{
			name: "javascript sibling require fails", lang: "javascript", status: api.StatusRuntimeError,
			req: Request{FileName: "req.js", Content: "require('./sibling_module_xyz');\n"},
			check: func(t *testing.T, res api.RunResult) {
				if !strings.Contains(res.Stderr, "Cannot find module") {
					t.Fatalf("stderr = %q", res.Stderr)
				}
			},
		},
		{
			name: "java file name needn't match the class", lang: "java", status: api.StatusSuccess,
			req: Request{FileName: "apple.java", Stdin: "3 4\n", Content: "import java.util.*;\npublic class Main {\n" +
				"  public static void main(String[] a) {\n    Scanner s = new Scanner(System.in);\n" +
				"    System.out.println(s.nextInt() + s.nextInt());\n  }\n}\n"},
			check: func(t *testing.T, res api.RunResult) {
				if res.Stdout != "7\n" {
					t.Fatalf("stdout = %q", res.Stdout)
				}
			},
		},
		{
			name: "java compile error is a compile error", lang: "java", status: api.StatusCompileError,
			req: Request{FileName: "Bad.java", Content: "public class Bad {\n  public static void main(String[] a) {\n    int x = \"s\";\n  }\n}\n"},
			check: func(t *testing.T, res api.RunResult) {
				if !strings.Contains(res.CompileOutput, "Bad.java:3: error: incompatible types") {
					t.Fatalf("compiler output = %q", res.CompileOutput)
				}
				if strings.Contains(res.CompileOutput, "runs/run-") {
					t.Fatalf("temp path not stripped: %q", res.CompileOutput)
				}
			},
		},
		{
			name: "java exception is a runtime error", lang: "java", status: api.StatusRuntimeError,
			req: Request{FileName: "Boom.java", Content: "public class Boom {\n  public static void main(String[] a) {\n    throw new IllegalStateException(\"boom\");\n  }\n}\n"},
			check: func(t *testing.T, res api.RunResult) {
				if !strings.Contains(res.Stderr, "IllegalStateException: boom") || !strings.Contains(res.Stderr, "Boom.java:3") {
					t.Fatalf("stderr = %q", res.Stderr)
				}
			},
		},
		{
			name: "java one-line program", lang: "java", status: api.StatusSuccess,
			req: Request{FileName: "Hi.java", Content: "public class Hi { public static void main(String[] a) { System.out.print(\"hi\"); } }\n"},
		},
	}
	r := newTestRunner(t, nil)
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			requireToolchain(t, tt.lang)
			res := runBuffered(r, context.Background(), tt.req)
			if res.Status != tt.status {
				t.Fatalf("status = %s, want %s; result: %+v", res.Status, tt.status, res)
			}
			if tt.check != nil {
				tt.check(t, res)
			}
		})
	}
	assertTempEmpty(t, r)
}

func TestSiblingFileIsNotVisible(t *testing.T) {
	requireToolchain(t, "python")
	r := newTestRunner(t, nil)
	// Even with a sibling in the same temp root, the run dir only has the one file.
	res := runBuffered(r, context.Background(), Request{
		FileName: "ls.py",
		Content:  "import os\nprint(sorted(os.listdir('.')))\n",
	})
	if res.Status != api.StatusSuccess || strings.TrimSpace(res.Stdout) != "['ls.py']" {
		t.Fatalf("run dir is not isolated: %+v", res)
	}
}

func TestOutputLimit(t *testing.T) {
	requireToolchain(t, "python")
	r := newTestRunner(t, func(s *api.Settings) { s.Limits.OutputLimitMB = 1 })
	res := runBuffered(r, context.Background(), Request{
		FileName: "spam.py",
		Content:  "while True:\n    print('x' * 1000)\n",
	})
	if res.Status != api.StatusOutputLimitExceeded || !res.Truncated {
		t.Fatalf("status = %s truncated=%v", res.Status, res.Truncated)
	}
	if got := len(res.Stdout) + len(res.Stderr); got != 1<<20 {
		t.Fatalf("captured %d bytes, want exactly %d", got, 1<<20)
	}
}

func TestPeakMemory(t *testing.T) {
	requireToolchain(t, "cpp")
	r := newTestRunner(t, nil)
	// 40 MB held, then freed before the program ends.
	res := runBuffered(r, context.Background(), Request{
		FileName: "peak.cpp",
		Stdin:    "40",
		Content:  "#include <vector>\n#include <cstdio>\nint main(){ int n; std::scanf(\"%d\", &n); long s = 0; { std::vector<char> v(n << 20, 1); for (char c : v) s += c; } std::printf(\"%ld\\n\", s); }\n",
	})
	if res.Status != api.StatusSuccess || res.PeakMemoryBytes == nil {
		t.Fatalf("status %s, peak %v (%s)", res.Status, res.PeakMemoryBytes, res.Message)
	}
	if mb := *res.PeakMemoryBytes >> 20; mb < 40 || mb > 50 || res.PeakMemoryAtMost {
		t.Errorf("peak %d MB (at most: %v), want about 40 MB", mb, res.PeakMemoryAtMost)
	}
	// A stopped program has no peak.
	ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
	defer cancel()
	res = runBuffered(r, ctx, Request{FileName: "loop.cpp", Content: "int main(){ for(;;){} }\n"})
	if res.Status != api.StatusStopped || res.PeakMemoryBytes != nil {
		t.Errorf("stopped: status %s, peak %v", res.Status, res.PeakMemoryBytes)
	}
}

func TestMemoryLimit(t *testing.T) {
	requireToolchain(t, "python")
	r := newTestRunner(t, func(s *api.Settings) { s.Limits.MemoryLimitMB = 64 })
	res := runBuffered(r, context.Background(), Request{
		FileName: "mem.py",
		Content:  "import time\nb = []\nwhile True:\n    b.append(bytearray(8 << 20))\n    time.sleep(0.01)\n",
	})
	if res.Status != api.StatusMemoryLimitExceeded {
		t.Fatalf("status = %s (%s)", res.Status, res.Message)
	}
}

func TestStopKillsProcessTree(t *testing.T) {
	requireToolchain(t, "python")
	r := newTestRunner(t, nil)
	marker := filepath.Join(t.TempDir(), "child-alive")
	// The parent spawns a child that would create the marker file after 1.5s.
	content := `import subprocess, sys, time
subprocess.Popen([sys.executable, "-c", "import time; time.sleep(1.5); open(` + pyQuote(marker) + `, 'w').close()"])
print("started", flush=True)
time.sleep(60)
`
	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(500*time.Millisecond, cancel)
	start := time.Now()
	res := runBuffered(r, ctx, Request{FileName: "tree.py", Content: content})
	if res.Status != api.StatusStopped {
		t.Fatalf("status = %s (%s)", res.Status, res.Message)
	}
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Fatalf("stop took %v", elapsed)
	}
	if !strings.Contains(res.Stdout, "started") {
		t.Fatalf("output so far not kept: %q", res.Stdout)
	}
	time.Sleep(2 * time.Second)
	if _, err := os.Stat(marker); err == nil {
		t.Fatal("child process survived Stop")
	}
	assertTempEmpty(t, r)
}

func TestOutputPath(t *testing.T) {
	tests := []struct{ in, want string }{
		{"main.c", "main"},
		{".c", "program"},
	}
	for _, tt := range tests {
		if got := filepath.Base(outputPath("/d", tt.in)); got != tt.want {
			t.Errorf("outputPath(%q) = %q, want %q", tt.in, got, tt.want)
		}
	}
	// A file without extension must not be overwritten by its own executable.
	if got := filepath.Base(outputPath("/d", "prog")); got == "prog" {
		t.Errorf("outputPath clashes with source")
	}
}

func assertTempEmpty(t *testing.T, r *Runner) {
	t.Helper()
	entries, err := os.ReadDir(r.root.dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Fatalf("temp root not cleaned: %d entries left", len(entries))
	}
}

func pyQuote(s string) string { return "r'" + s + "'" }

func TestRunUsesTheVersionPickedInSettings(t *testing.T) {
	requireToolchain(t, "python")
	python, err := exec.LookPath("python3")
	if err != nil {
		testenv.Need(t, "python3", "python3 not on PATH")
	}
	// A wrapper that marks its output, so the test can tell it ran instead of python3.
	dir := t.TempDir()
	wrapper := filepath.Join(dir, "my-python")
	script := "#!/bin/sh\nif [ \"$1\" = --version ]; then echo 'Python 3.99.0'; exit; fi\necho via-wrapper\nexec " + python + " \"$@\"\n"
	if err := os.WriteFile(wrapper, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	run := func(ls api.LanguageSettings) api.RunResult {
		r := newTestRunner(t, func(s *api.Settings) {
			s.Languages["python"] = settings.Normalize(api.Settings{Languages: map[string]api.LanguageSettings{"python": ls}}, nil).Languages["python"]
		})
		return runBuffered(r, context.Background(), Request{FileName: "w.py", Content: "print('hi')\n"})
	}

	// Added and pinned.
	if res := run(api.LanguageSettings{Paths: []string{wrapper}, Program: wrapper}); res.Status != api.StatusSuccess || res.Stdout != "via-wrapper\nhi\n" {
		t.Fatalf("pinned added path not used: %+v", res)
	}
	// Added only: it is the newest (3.99), so Latest picks it.
	if res := run(api.LanguageSettings{Paths: []string{wrapper}}); res.Stdout != "via-wrapper\nhi\n" {
		t.Fatalf("newest added path not used: %+v", res)
	}
	// Pinned but gone: the latest found runs instead.
	if res := run(api.LanguageSettings{Program: "/nowhere/python9"}); res.Status != api.StatusSuccess || res.Stdout != "hi\n" {
		t.Fatalf("missing pin didn't fall back: %+v", res)
	}
}

// bufferSink collects a run's output in memory, for tests.
type bufferSink struct {
	mu      sync.Mutex
	streams [3]bytes.Buffer
}

func (b *bufferSink) Phase(api.RunPhase)            {}
func (b *bufferSink) CaseStart(int)                 {}
func (b *bufferSink) CaseResult(int, api.RunResult) {}

func (b *bufferSink) Output(stream Stream, p []byte) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.streams[stream].Write(p)
}

func (b *bufferSink) String(stream Stream) string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.streams[stream].String()
}

// runBuffered runs a request and returns the result with all its output filled in.
func runBuffered(r *Runner, ctx context.Context, req Request) api.RunResult {
	sink := &bufferSink{}
	res := r.Run(ctx, req, sink)
	res.CompileOutput = sink.String(StreamCompile)
	res.Stdout = sink.String(StreamStdout)
	res.Stderr = sink.String(StreamStderr)
	return res
}

// Deep recursion has room, as on a judge: the program's stack is 256 MB (within the memory
// limit), not the usual 8 MB.
func TestDeepRecursion(t *testing.T) {
	requireToolchain(t, "cpp")
	// About 110 MB of stack: 100000 calls with a 1 KB frame each.
	deep := "#include <cstdio>\nint f(int n){ volatile char b[1024]; b[0] = (char)n; if (n == 0) return 0; return f(n - 1) + b[0]; }\nint main(){ std::printf(\"%d\\n\", f(100000)); }\n"
	r := newTestRunner(t, func(s *api.Settings) { s.Limits.MemoryLimitMB = 1024 })
	if res := runBuffered(r, context.Background(), Request{FileName: "deep.cpp", Content: deep}); res.Status != api.StatusSuccess {
		t.Fatalf("deep recursion: %s %s %s", res.Status, res.Message, res.Stderr)
	}
	// Within the memory limit: with 64 MB, the stack is 64 MB, and it overflows.
	r = newTestRunner(t, func(s *api.Settings) { s.Limits.MemoryLimitMB = 64 })
	if res := runBuffered(r, context.Background(), Request{FileName: "deep.cpp", Content: deep}); res.Status == api.StatusSuccess {
		t.Fatal("a 110 MB stack fit in a 64 MB memory limit")
	}
}

// The same code built before runs that build (its warnings shown again); a changed
// character, other flags or a test case run in between don't get a stale one.
func TestBuildCache(t *testing.T) {
	requireToolchain(t, "cpp")
	cache := t.TempDir()
	withCache := func(mutate func(*api.Settings)) *Runner {
		r := newTestRunner(t, mutate)
		r.builds = &buildCache{dir: cache}
		return r
	}
	r := withCache(nil)
	code := "#include <cstdio>\nint main(){ int unused; std::puts(\"one\"); }\n"
	run := func(r *Runner, content string) api.RunResult {
		return runBuffered(r, context.Background(), Request{FileName: "a.cpp", Content: content})
	}

	first := run(r, code)
	if first.Status != api.StatusSuccess || first.BuildReused || first.CompileTimeMs == nil || !strings.Contains(first.CompileOutput, "unused") {
		t.Fatalf("first run: %+v", first)
	}
	again := run(r, code)
	if again.Status != api.StatusSuccess || !again.BuildReused || again.CompileTimeMs != nil || again.Stdout != "one\n" {
		t.Fatalf("same code: %+v", again)
	}
	if !strings.Contains(again.CompileOutput, "unused") {
		t.Errorf("the build's warnings aren't shown again: %q", again.CompileOutput)
	}

	// One character more: built anew, and it's the new program that runs.
	changed := run(r, strings.Replace(code, "one", "two", 1))
	if changed.BuildReused || changed.Stdout != "two\n" {
		t.Fatalf("changed code: reused %v, %q", changed.BuildReused, changed.Stdout)
	}
	// Other flags: built anew.
	other := withCache(func(s *api.Settings) {
		cpp := s.Languages["cpp"]
		cpp.Flags = "-O0"
		s.Languages["cpp"] = cpp
	})
	if res := run(other, code); res.BuildReused {
		t.Fatal("other flags reused the build")
	}
	// Test cases use the cache too.
	res := runBuffered(r, context.Background(), Request{FileName: "a.cpp", Content: code, Cases: []string{"", ""}})
	if res.Status != api.StatusSuccess || !res.BuildReused {
		t.Fatalf("cases: %+v", res)
	}
}

// A header from another folder changed: Run uses the kept build, Rebuild compiles and keeps
// the new one. After a rebuild that failed, the old program doesn't run.
func TestRebuild(t *testing.T) {
	requireToolchain(t, "cpp")
	lib := t.TempDir()
	header := func(text string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(lib, "value.h"), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	r := newTestRunner(t, func(s *api.Settings) {
		cpp := s.Languages["cpp"]
		cpp.Flags = "-I" + lib
		s.Languages["cpp"] = cpp
	})
	r.builds = &buildCache{dir: t.TempDir()}
	check := func(what string, rebuild bool, status api.RunStatus, stdout string, reused bool) {
		t.Helper()
		res := runBuffered(r, context.Background(), Request{
			FileName: "a.cpp", Rebuild: rebuild,
			Content: "#include <cstdio>\n#include \"value.h\"\nint main(){ std::printf(\"%d\", VALUE); }\n",
		})
		if res.Status != status || res.Stdout != stdout || res.BuildReused != reused {
			t.Fatalf("%s: %s, %q, reused %v", what, res.Status, res.Stdout, res.BuildReused)
		}
	}
	header("#define VALUE 1\n")
	check("first run", false, api.StatusSuccess, "1", false)
	header("#define VALUE 2\n")
	check("run", false, api.StatusSuccess, "1", true)
	check("rebuild", true, api.StatusSuccess, "2", false)
	check("run after the rebuild", false, api.StatusSuccess, "2", true)
	header("")
	check("rebuild that fails", true, api.StatusCompileError, "", false)
	check("run after it", false, api.StatusCompileError, "", false)
}

// The cache keeps the builds used last, buildsKept of them.
func TestBuildCacheKeepsTheLast(t *testing.T) {
	dir := t.TempDir()
	c := &buildCache{dir: dir}
	old := time.Now().Add(-time.Hour)
	for i := range buildsKept + 5 {
		d := filepath.Join(dir, fmt.Sprintf("old-%02d", i))
		if err := os.Mkdir(d, 0o700); err != nil {
			t.Fatal(err)
		}
		when := old.Add(time.Duration(i) * time.Second) // old-00 is the least recently used
		_ = os.Chtimes(d, when, when)
	}
	out := filepath.Join(t.TempDir(), "program")
	if err := os.WriteFile(out, []byte("x"), 0o700); err != nil {
		t.Fatal(err)
	}
	c.put("new", out, []byte("warning"))
	entries, _ := os.ReadDir(dir)
	if len(entries) != buildsKept {
		t.Fatalf("%d builds kept, want %d", len(entries), buildsKept)
	}
	if _, err := os.Stat(filepath.Join(dir, "new")); err != nil {
		t.Fatal("the new build was dropped")
	}
	if _, err := os.Stat(filepath.Join(dir, "old-05")); !os.IsNotExist(err) {
		t.Fatal("old-05 should be gone: the six least recently used go")
	}
	if log, ok := c.get("new", filepath.Join(t.TempDir(), "p")); !ok || string(log) != "warning" {
		t.Fatalf("get: %q %v", log, ok)
	}
}

// A build over buildMax isn't kept (a program with a huge initialised array is as big as the
// array), and one kept by an earlier Milli goes with the next build.
func TestBuildCacheSkipsHugeBuilds(t *testing.T) {
	dir := t.TempDir()
	c := &buildCache{dir: dir}
	huge := func(path string) {
		t.Helper()
		f, err := os.Create(path)
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		if err := f.Truncate(buildMax + 1); err != nil {
			t.Fatal(err)
		}
	}
	old := filepath.Join(dir, "old")
	if err := os.Mkdir(old, 0o700); err != nil {
		t.Fatal(err)
	}
	huge(filepath.Join(old, "program"))

	out := filepath.Join(t.TempDir(), "program")
	huge(out)
	c.put("huge", out, nil)
	if _, err := os.Stat(filepath.Join(dir, "huge")); !os.IsNotExist(err) {
		t.Error("a huge build was kept")
	}
	small := filepath.Join(t.TempDir(), "program")
	if err := os.WriteFile(small, []byte("x"), 0o700); err != nil {
		t.Fatal(err)
	}
	c.put("small", small, nil)
	if _, err := os.Stat(filepath.Join(dir, "small")); err != nil {
		t.Error("the small build wasn't kept")
	}
	if _, err := os.Stat(old); !os.IsNotExist(err) {
		t.Error("the huge build kept before is still there")
	}
}

// A program's environment is the same whatever Milli was started from: no forced colour, a
// TERM that says its output isn't a terminal, none of systemd's or Milli's variables, and
// a UTF-8 locale when there's none.
func TestProgramEnvironment(t *testing.T) {
	requireToolchain(t, "python")
	defer func(old func() []string) { environ = old }(environ)
	environ = func() []string {
		return []string{"PATH=" + os.Getenv("PATH"), "HOME=" + os.Getenv("HOME"), "FORCE_COLOR=1", "TERM=xterm-kitty",
			"COLORTERM=truecolor", "JOURNAL_STREAM=8:1234", "INVOCATION_ID=abc", "MILLI_LOG=debug", "KEEP_ME=yes"}
	}
	r := newTestRunner(t, nil)
	show := "import os\nfor k in ['FORCE_COLOR','TERM','COLORTERM','JOURNAL_STREAM','INVOCATION_ID','MILLI_LOG','NO_COLOR','LANG','KEEP_ME']:\n    print(k, os.environ.get(k, '-'))\n"
	res := runBuffered(r, context.Background(), Request{FileName: "env.py", Content: show})
	want := "FORCE_COLOR -\nTERM dumb\nCOLORTERM -\nJOURNAL_STREAM -\nINVOCATION_ID -\nMILLI_LOG -\nNO_COLOR 1\nLANG C.UTF-8\nKEEP_ME yes\n"
	if res.Status != api.StatusSuccess || res.Stdout != want {
		t.Fatalf("environment:\n%s(%s %s)", res.Stdout, res.Status, res.Stderr)
	}
	// A locale that's set is kept.
	if got := programEnv([]string{"LANG=de_DE.UTF-8"}, nil); slices.Contains(got, "LANG=C.UTF-8") || !slices.Contains(got, "LANG=de_DE.UTF-8") {
		t.Fatalf("a set locale: %v", got)
	}
}

// A kept build that's empty (a power cut before it reached the disk) isn't run: the code is
// compiled again, and that build is kept in its place.
func TestBuildCacheDropsADamagedBuild(t *testing.T) {
	c := &buildCache{dir: t.TempDir()}
	out := filepath.Join(t.TempDir(), "program")
	if err := os.WriteFile(out, []byte("x"), 0o700); err != nil {
		t.Fatal(err)
	}
	c.put("k", out, nil)
	if err := os.Truncate(filepath.Join(c.dir, "k", "program"), 0); err != nil {
		t.Fatal(err)
	}
	if _, ok := c.get("k", filepath.Join(t.TempDir(), "p")); ok {
		t.Fatal("an empty program was used")
	}
	c.put("k", out, nil)
	if _, ok := c.get("k", filepath.Join(t.TempDir(), "p")); !ok {
		t.Fatal("the new build wasn't kept")
	}
}

// A compiler's two output streams are written at the same time (for the race detector).
func TestLogCaptureFromTwoStreams(t *testing.T) {
	var l logCapture
	var both sync.WaitGroup
	for range 2 {
		both.Go(func() {
			for range 100 {
				_, _ = l.Write([]byte("warning\n"))
			}
		})
	}
	both.Wait()
	if l.buf.Len() != 200*len("warning\n") {
		t.Fatalf("kept %d bytes", l.buf.Len())
	}
}
