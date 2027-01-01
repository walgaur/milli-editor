package toolchain

import (
	"context"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"milli/internal/api"
	"milli/internal/language"
)

// fake writes an executable script that prints a version line.
func fake(t *testing.T, dir, name, line string) string {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	p := filepath.Join(dir, name)
	if err := os.WriteFile(p, []byte("#!/bin/sh\necho '"+line+"'\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	return p
}

// pyDef looks for python3.N and python3 on PATH and in <home>/pythons/*/bin.
var pyDef = language.Definition{ID: "py", Name: "Python", Toolchain: language.Toolchain{
	Usual:       "python3",
	Programs:    []language.Program{{Name: `python3\.\d+`}, {Name: `python3`}, {Name: `python`}, {Name: `pypy3`, Family: "PyPy"}},
	Dirs:        []string{"~/pythons/*/bin"},
	VersionArgs: []string{"--version"},
	MinVersion:  "3",
}}

// isolate gives the test its own PATH and home folder.
func isolate(t *testing.T) (bin, home string) {
	t.Helper()
	bin, home = t.TempDir(), t.TempDir()
	t.Setenv("PATH", bin)
	t.Setenv("HOME", home)
	return bin, home
}

func labels(f Found) []string {
	var out []string
	for _, v := range f.Versions {
		out = append(out, v.Label())
	}
	return out
}

func TestFindListsNewestFirstAndMergesLinks(t *testing.T) {
	bin, home := isolate(t)
	py312 := fake(t, bin, "python3.12", "Python 3.12.4")
	fake(t, bin, "python3.15", "Python 3.15.0a2") // a pre-release still counts as newest
	if err := os.Symlink(py312, filepath.Join(bin, "python3")); err != nil {
		t.Fatal(err)
	}
	fake(t, bin, "python", "Python 2.7.18")              // too old
	fake(t, bin, "python3-config", "not an interpreter") // name doesn't fit
	fake(t, filepath.Join(home, "pythons", "3.13.1", "bin"), "python3.13", "Python 3.13.1")
	fake(t, filepath.Join(home, ".pyenv", "shims"), "python3.9", "Python 3.9.0") // shims are skipped
	t.Setenv("PATH", bin+":"+filepath.Join(home, ".pyenv", "shims"))
	fake(t, bin, "pypy3", "Python 3.10.14 (abc) [PyPy 7.3.17]")

	f := NewDetector(time.Minute).Find(context.Background(), pyDef, nil, nil)
	if got, want := labels(f), []string{"3.15.0a2", "3.13.1", "3.12.4", "PyPy 3.10.14"}; !slices.Equal(got, want) {
		t.Fatalf("versions = %q, want %q", got, want)
	}
	// python3 → python3.12 is listed once, by its real name.
	if v := f.Versions[2]; v.Path != py312 {
		t.Errorf("3.12 listed as %s", v.Path)
	}
}

func TestAddedPathsReplaceFoundAndReportProblems(t *testing.T) {
	bin, home := isolate(t)
	fake(t, bin, "python3.12", "Python 3.12.4")
	fake(t, bin, "python3.11", "Python 3.11.9")
	mine := fake(t, filepath.Join(home, "venv", "bin"), "python", "Python 3.12.4")
	newer := fake(t, filepath.Join(home, "build"), "py-dev", "Python 3.16.0a1")
	old := fake(t, filepath.Join(home, "old"), "python", "Python 2.7.18")
	notExec := filepath.Join(home, "plain")
	if err := os.WriteFile(notExec, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}

	added := []string{"~/venv/bin/python", newer, old, notExec, "/nowhere/python", home}
	f := NewDetector(time.Minute).Find(context.Background(), pyDef, added, nil)
	if got, want := labels(f), []string{"3.16.0a1", "3.12.4", "3.11.9"}; !slices.Equal(got, want) {
		t.Fatalf("versions = %q, want %q", got, want)
	}
	if v := f.Versions[1]; v.Path != mine || !v.Added {
		t.Errorf("3.12.4 should be the added one: %+v", v)
	}
	problems := map[string]string{}
	for _, p := range f.Problems {
		problems[p.Path] = p.Problem
	}
	for path, want := range map[string]string{
		"~/venv/bin/python": "",
		newer:               "",
		old:                 "too old",
		notExec:             "not executable",
		"/nowhere/python":   "not found",
		home:                "folder",
	} {
		if got := problems[path]; (want == "") != (got == "") || !strings.Contains(got, want) {
			t.Errorf("problem for %s = %q, want %q", path, got, want)
		}
	}
	if len(f.Problems) != len(added) {
		t.Errorf("problems listed %d paths, want each of the %d added", len(f.Problems), len(added))
	}
}

// Virtual environments made from the same Python link to the same program, but each has its
// own packages: every one added is listed, and a pin runs the one it names.
func TestVirtualEnvironmentsOfOnePython(t *testing.T) {
	bin, home := isolate(t)
	base := fake(t, bin, "python3.12", "Python 3.12.4")
	venv := func(name string) string {
		t.Helper()
		dir := filepath.Join(home, name)
		if err := os.MkdirAll(filepath.Join(dir, "bin"), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "pyvenv.cfg"), []byte("home = "+bin+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		for link, target := range map[string]string{"python": base, "python3": "python"} {
			if err := os.Symlink(target, filepath.Join(dir, "bin", link)); err != nil {
				t.Fatal(err)
			}
		}
		return filepath.Join(dir, "bin", "python")
	}
	one, two := venv("one"), venv("two")
	d := NewDetector(time.Minute)
	// The second one is added twice, by two names of its one program.
	ls := api.LanguageSettings{Paths: []string{one, two, two + "3", base}}
	var paths []string
	for _, v := range d.Find(context.Background(), pyDef, ls.Paths, nil).Versions {
		paths = append(paths, v.Path)
	}
	slices.Sort(paths)
	want := []string{base, one, two}
	slices.Sort(want)
	if !slices.Equal(paths, want) {
		t.Fatalf("listed %q, want %q", paths, want)
	}
	for pin, want := range map[string]string{one: one, two: two, two + "3": two, base: base, "python3.12": base} {
		ls.Program = pin
		if st := d.Resolve(context.Background(), pyDef, ls); !st.Pinned || st.Program != want {
			t.Errorf("pinned %s: runs %s (pinned %v), want %s", pin, st.Program, st.Pinned, want)
		}
	}
}

func TestResolvePinAndFallback(t *testing.T) {
	bin, _ := isolate(t)
	fake(t, bin, "python3.13", "Python 3.13.1")
	py312 := fake(t, bin, "python3.12", "Python 3.12.4")
	d := NewDetector(time.Minute)
	ctx := context.Background()

	st := d.Resolve(ctx, pyDef, api.LanguageSettings{})
	if !st.Available || st.Command[0] != filepath.Join(bin, "python3.13") || st.Pinned || st.Version != "Python 3.13.1" {
		t.Fatalf("latest: %+v", st)
	}
	st = d.Resolve(ctx, pyDef, api.LanguageSettings{Program: py312})
	if st.Command[0] != py312 || !st.Pinned {
		t.Fatalf("pinned by path: %+v", st)
	}
	// An older setting names the program on PATH.
	if st = d.Resolve(ctx, pyDef, api.LanguageSettings{Program: "python3.12"}); st.Command[0] != py312 || !st.Pinned {
		t.Fatalf("pinned by name: %+v", st)
	}
	// Gone: the latest is used, and it says so.
	st = d.Resolve(ctx, pyDef, api.LanguageSettings{Program: "/gone/python3.9"})
	if st.Command[0] != filepath.Join(bin, "python3.13") || !st.PinMissing || st.Pinned {
		t.Fatalf("missing pin: %+v", st)
	}
}

func TestFamiliesAndNeeds(t *testing.T) {
	bin, home := isolate(t)
	fake(t, bin, "g++", "g++ (GCC) 14.2.1 20250110 (Red Hat 14.2.1-7)")
	fake(t, bin, "clang++", "clang version 19.1.7 (Fedora 19.1.7-2.fc41)")
	cpp := language.Definition{ID: "cpp", Name: "C++", Toolchain: language.Toolchain{
		Usual:       "g++",
		Programs:    []language.Program{{Name: `g\+\+`, Family: "GCC"}, {Name: `clang\+\+`, Family: "Clang"}},
		VersionArgs: []string{"--version"},
	}}
	d := NewDetector(time.Minute)
	// GCC first although Clang's number is bigger: they're different compilers.
	if got, want := labels(d.Find(context.Background(), cpp, nil, nil)), []string{"GCC 14.2.1", "Clang 19.1.7"}; !slices.Equal(got, want) {
		t.Fatalf("C++ = %q, want %q", got, want)
	}

	java := language.Definition{ID: "java", Name: "Java", Toolchain: language.Toolchain{
		Usual: "java", Programs: []language.Program{{Name: `java`}}, Dirs: []string{"~/jvm/*/bin"},
		VersionArgs: []string{"--version"}, MinVersion: "11", Needs: []string{"javac"},
	}}
	jdk := filepath.Join(home, "jvm", "jdk-21", "bin")
	fake(t, jdk, "java", "openjdk 21.0.5 2024-10-15 LTS")
	fake(t, jdk, "javac", "javac 21.0.5")
	fake(t, filepath.Join(home, "jvm", "jre-25", "bin"), "java", "openjdk 25 2025-09-16") // no javac
	got := d.Find(context.Background(), java, []string{filepath.Join(home, "jvm", "jre-25", "bin", "java")}, nil)
	if l := labels(got); !slices.Equal(l, []string{"21.0.5"}) {
		t.Fatalf("Java = %q, want only the JDK", l)
	}
	if p := got.Problems[0].Problem; !strings.Contains(p, "no javac next to it") {
		t.Errorf("JRE problem = %q", p)
	}
}

func TestScanIsCachedAndRefreshed(t *testing.T) {
	bin, _ := isolate(t)
	fake(t, bin, "python3.12", "Python 3.12.4")
	d := NewDetector(time.Hour)
	if n := len(d.Find(context.Background(), pyDef, nil, nil).Versions); n != 1 {
		t.Fatalf("found %d", n)
	}
	fake(t, bin, "python3.13", "Python 3.13.1")
	if n := len(d.Find(context.Background(), pyDef, nil, nil).Versions); n != 1 {
		t.Fatalf("scan not reused: found %d", n)
	}
	d.Refresh()
	if n := len(d.Find(context.Background(), pyDef, nil, nil).Versions); n != 2 {
		t.Fatalf("after Refresh: found %d", n)
	}
}

func TestParseAndCompareVersions(t *testing.T) {
	for line, want := range map[string]string{
		"Python 3.14.0":    "3.14.0",
		"Python 3.15.0a2":  "3.15.0a2",
		"Python 3.14.0rc1": "3.14.0rc1",
		"v24.1.0":          "24.1.0",
		"gcc (GCC) 14.2.1 20250110 (Red Hat 14.2.1-7)":  "14.2.1",
		"gcc-13 (Ubuntu 13.2.0-23ubuntu4) 13.2.0":       "13.2.0",
		"Debian clang version 19.1.7 (3+b1)":            "19.1.7",
		"openjdk 25 2025-09-16":                         "25",
		"openjdk 17.0.17 2025-10-21 LTS":                "17.0.17",
		"openjdk 26-ea 2026-03-17":                      "26-ea",
		"Python 3.10.14 (39dc8d3c85a7) [PyPy 7.3.17 …]": "3.10.14",
	} {
		got, _, ok := parseVersion(line)
		if !ok || got != want {
			t.Errorf("parseVersion(%q) = %q, %v; want %q", line, got, ok, want)
		}
	}
	if _, _, ok := parseVersion("no digits here"); ok {
		t.Error("parsed a version from a line without one")
	}
	order := []string{"Python 3.8.20", "Python 3.12.4", "Python 3.15.0a1", "Python 3.15.0a2", "Python 3.15.0b1", "Python 3.15.0rc1", "Python 3.15.0", "Python 3.15.1", "openjdk 26-ea", "openjdk 26"}
	for i := 1; i < len(order); i++ {
		_, a, _ := parseVersion(order[i-1])
		_, b, _ := parseVersion(order[i])
		if compareVersions(a, b) >= 0 || compareVersions(b, a) <= 0 {
			t.Errorf("%q should be older than %q", order[i-1], order[i])
		}
	}
}

func TestMissingMessage(t *testing.T) {
	cpp := language.Definition{Name: "C++", Build: [][]string{{"{tool}"}}}
	java := language.Definition{Name: "Java", ToolNoun: "JDK"}
	if got := MissingMessage(cpp, Status{Program: "g++"}); !strings.Contains(got, "C++ compiler not found (g++)") || !strings.Contains(got, "add its path in Settings → Languages") {
		t.Errorf("MissingMessage = %q", got)
	}
	st := Status{Program: "java", Found: Found{Problems: []api.AddedPath{{Path: "/opt/jre/bin/java", Problem: "no javac next to it"}}}}
	if got := MissingMessage(java, st); !strings.Contains(got, "JDK not found (java)") || !strings.Contains(got, "/opt/jre/bin/java, no javac next to it") {
		t.Errorf("MissingMessage = %q", got)
	}
}

// Every built-in language's program names are valid patterns.
func TestDefinitionPatterns(t *testing.T) {
	for _, def := range language.MustDefault().All() {
		if def.Toolchain.Usual == "" || len(def.Toolchain.Programs) == 0 {
			t.Errorf("%s: no programs to look for", def.ID)
		}
		for _, p := range def.Toolchain.Programs {
			if _, err := regexp.Compile(`^(?:` + p.Name + `)$`); err != nil {
				t.Errorf("%s: bad program pattern %q: %v", def.ID, p.Name, err)
			}
		}
		if _, ok := match(def.Toolchain, def.Toolchain.Usual); !ok {
			t.Errorf("%s: the usual program %q doesn't match its patterns", def.ID, def.Toolchain.Usual)
		}
	}
}

func TestSkippedFolders(t *testing.T) {
	bin, home := isolate(t)
	fake(t, bin, "python3.12", "Python 3.12.4")
	uv := filepath.Join(home, ".local", "share", "uv", "python", "cpython-3.13.1", "bin")
	py313 := fake(t, uv, "python3.13", "Python 3.13.1")
	if err := os.Symlink(py313, filepath.Join(uv, "python3")); err != nil { // the same program twice
		t.Fatal(err)
	}
	// A link on PATH into the skipped folder is skipped too.
	if err := os.Symlink(py313, filepath.Join(bin, "python3.13")); err != nil {
		t.Fatal(err)
	}
	def := pyDef
	def.Toolchain.Dirs = []string{"~/.local/share/uv/python/*/bin"}
	mine := fake(t, filepath.Join(home, ".local", "share", "uv", "mine", "bin"), "python3.11", "Python 3.11.9")

	d := NewDetector(time.Minute)
	if got := labels(d.Find(context.Background(), def, nil, nil)); !slices.Equal(got, []string{"3.13.1", "3.12.4"}) {
		t.Fatalf("without skipping: %q", got)
	}
	f := d.Find(context.Background(), def, []string{mine}, []string{"~/.local/share/uv/", "/nowhere"})
	// The user's own path inside the skipped folder is still listed.
	if got := labels(f); !slices.Equal(got, []string{"3.12.4", "3.11.9"}) {
		t.Fatalf("skipping uv: %q", got)
	}
	want := []api.SkippedFolder{{Path: "~/.local/share/uv/", Hidden: 1}, {Path: "/nowhere", Hidden: 0}}
	if !slices.Equal(f.Skipped, want) {
		t.Fatalf("skipped = %+v, want %+v", f.Skipped, want)
	}

	// Patterns: "*/uv/*" and plain "uv" match at any depth, like the folder itself.
	for _, pat := range []string{"*/uv/*", "uv", "**/share/uv", "~/.local/*/uv", "cpython-3.13*", "python3.13"} {
		f := d.Find(context.Background(), def, nil, []string{pat})
		if got := labels(f); !slices.Equal(got, []string{"3.12.4"}) || f.Skipped[0].Hidden != 1 {
			t.Errorf("skip %q: %q, hides %d", pat, got, f.Skipped[0].Hidden)
		}
	}
	for _, pat := range []string{"/uv", "uvx", "~/uv", "*/uv/*/*/*/bin/python3.12"} {
		f := d.Find(context.Background(), def, nil, []string{pat})
		if got := labels(f); len(got) != 2 {
			t.Errorf("skip %q should hide nothing: %q", pat, got)
		}
	}
}

func TestSkipPatterns(t *testing.T) {
	tests := []struct {
		pat, path string
		want      bool
	}{
		{"/opt/py", "/opt/py/bin/python3", true},
		{"/opt/py", "/opt/python/bin/python3", false},
		{"/opt/py*", "/opt/python/bin/python3", true},
		{"*/uv/*", "/home/a/.local/share/uv/python/bin/python3", true},
		{"*/uv/*", "/uv/python3", false}, // "*" is a folder: there's none above /uv
		{"*/uv", "/home/a/.local/share/uv/python/bin/python3", true},
		{"*/uv/*", "/home/a/uv", false},
		{"uv", "/home/a/.local/share/uv/python/bin/python3", true},
		{"uv", "/home/a/uvx/bin/python3", false},
		{".venv", "/home/a/proj/.venv/bin/python", true},
		{"/usr/lib/jvm/java-1*", "/usr/lib/jvm/java-17-openjdk/bin/java", true},
		{"/usr/lib/jvm/java-1*", "/usr/lib/jvm/java-21-openjdk/bin/java", false},
		{"/usr/**/bin/java", "/usr/lib/jvm/x/bin/java", true},
		{"/usr/**/java", "/usr/java", true},
		{"python3.?", "/usr/bin/python3.9", true},
		{"python3.?", "/usr/bin/python3.12", false},
		{"bin/python3.[89]", "/usr/bin/python3.8", true},
	}
	for _, tt := range tests {
		if got := skipFolders([]string{tt.pat}).match(tt.path) == 0; got != tt.want {
			t.Errorf("%q on %q: %v, want %v", tt.pat, tt.path, got, tt.want)
		}
	}
	if skipFolders([]string{"a/[x"}).match("/a/b") != -1 {
		t.Error("a bad pattern matches nothing")
	}
}

// A scan started by a request that's then cancelled (a run stopped, a page reloaded) still
// finishes for the others waiting on it: they don't get "not found" for an interpreter
// that's there.
func TestCancelledStarterDoesntSpoilTheScan(t *testing.T) {
	bin, _ := isolate(t)
	p := filepath.Join(bin, "python3.12")
	if err := os.WriteFile(p, []byte("#!/bin/sh\n/bin/sleep 0.3\necho 'Python 3.12.4'\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	d := NewDetector(time.Hour)
	ctx, cancel := context.WithCancel(context.Background())
	started := make(chan struct{})
	go func() {
		close(started)
		d.Find(ctx, pyDef, nil, nil)
	}()
	<-started
	time.Sleep(50 * time.Millisecond) // the scan is probing the version
	waiting := make(chan Found, 1)
	go func() { waiting <- d.Find(context.Background(), pyDef, nil, nil) }()
	time.Sleep(50 * time.Millisecond)
	cancel()
	if got := labels(<-waiting); !slices.Equal(got, []string{"3.12.4"}) {
		t.Fatalf("the one waiting got %v", got)
	}
	// And it's kept: the next Find needs no new scan.
	if got := labels(d.Find(context.Background(), pyDef, nil, nil)); !slices.Equal(got, []string{"3.12.4"}) {
		t.Fatalf("after: %v", got)
	}
}

// What the next languages print and need: a version that isn't a word of its own (Go), a
// date after it (Rust), and an oldest version finer than a major one (Node.js running .ts).
func TestVersionShapes(t *testing.T) {
	bin, _ := isolate(t)
	fake(t, bin, "go", "go version go1.26.0-X:nodwarf5 linux/amd64")
	fake(t, bin, "rustc", "rustc 1.83.0 (90b35a623 2024-11-26)")
	fake(t, bin, "node22", "v22.9.0")
	fake(t, bin, "node23", "v23.6.0")
	d := NewDetector(time.Minute)
	find := func(tc language.Toolchain) string {
		return strings.Join(labels(d.Find(context.Background(), language.Definition{ID: tc.Usual, Toolchain: tc}, nil, nil)), " ")
	}
	version := []string{"--version"}
	for want, tc := range map[string]language.Toolchain{
		"1.26.0": {Usual: "go", Programs: []language.Program{{Name: `go`}}, VersionArgs: []string{"version"},
			VersionPattern: `^go version go(\d+(?:\.\d+)*(?:(?:rc|beta)\d+)?)`, MinVersion: "1.21"},
		"1.83.0": {Usual: "rustc", Programs: []language.Program{{Name: `rustc`}}, VersionArgs: version},
		"23.6.0": {Usual: "node", Programs: []language.Program{{Name: `node\d+`}}, VersionArgs: version, MinVersion: "22.18"},
	} {
		if got := find(tc); got != want {
			t.Errorf("%s: found %q, want %q", tc.Usual, got, want)
		}
	}
}
