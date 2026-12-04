package toolchain

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"milli/internal/language"
)

var missingDef = language.Definition{ID: "nope", Name: "Nope", Kind: language.Compiled, Detect: []language.Candidate{
	{Command: []string{"milli-definitely-not-installed-xyz"}, VersionArgs: []string{"--version"}},
	{Command: []string{"milli-also-not-installed-xyz"}},
}}

func TestDetectMissingAndCache(t *testing.T) {
	d := NewDetector(time.Minute)
	st := d.Detect(context.Background(), missingDef, "")
	if st.Available {
		t.Fatalf("expected unavailable, got %+v", st)
	}
	if st.Program != "milli-definitely-not-installed-xyz" || st.Custom {
		t.Errorf("Program = %q (custom %v), want the usual program's name", st.Program, st.Custom)
	}
	if _, ok := d.cache["nope\x00"]; !ok {
		t.Fatal("result not cached")
	}
}

// fakeCompiler writes an executable script that prints a version.
func fakeCompiler(t *testing.T, dir, name string) string {
	t.Helper()
	p := filepath.Join(dir, name)
	if err := os.WriteFile(p, []byte("#!/bin/sh\necho 'fake compiler 9.9'\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestDetectCustomPath(t *testing.T) {
	d := NewDetector(time.Minute)
	tool := fakeCompiler(t, t.TempDir(), "my-g++")

	st := d.Detect(context.Background(), missingDef, tool)
	if !st.Available || st.Version != "fake compiler 9.9" || !st.Custom || st.Program != tool {
		t.Fatalf("custom path: %+v", st)
	}
	if len(st.Command) != 1 || st.Command[0] != tool {
		t.Errorf("Command = %q, want the custom path", st.Command)
	}

	// Each path is detected (and cached) on its own: changing it takes effect at once.
	if st := d.Detect(context.Background(), missingDef, "/nowhere/g++"); st.Available || !st.Custom || st.Program != "/nowhere/g++" {
		t.Errorf("missing custom path: %+v", st)
	}
	if st := d.Detect(context.Background(), missingDef, ""); st.Available {
		t.Errorf("no path: %+v", st)
	}
}

func TestDetectCustomPathNotExecutable(t *testing.T) {
	p := filepath.Join(t.TempDir(), "plain-file")
	if err := os.WriteFile(p, []byte("not a program"), 0o644); err != nil {
		t.Fatal(err)
	}
	if st := NewDetector(time.Minute).Detect(context.Background(), missingDef, p); st.Available {
		t.Fatalf("a non-executable file was accepted: %+v", st)
	}
}

func TestDetectCustomPathFromHome(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	if err := os.MkdirAll(filepath.Join(home, "bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	fakeCompiler(t, filepath.Join(home, "bin"), "py")
	st := NewDetector(time.Minute).Detect(context.Background(), missingDef, "~/bin/py")
	if !st.Available || st.Command[0] != filepath.Join(home, "bin", "py") || st.Program != "~/bin/py" {
		t.Fatalf("~ path: %+v", st)
	}
}

func TestMissingMessage(t *testing.T) {
	cpp := language.Definition{Name: "C++", Kind: language.Compiled}
	py := language.Definition{Name: "Python", Kind: language.Interpreted}
	java := language.Definition{Name: "Java", Kind: language.Interpreted, ToolNoun: "JDK"}
	for _, c := range []struct {
		def  language.Definition
		st   Status
		want []string
	}{
		{cpp, Status{Program: "g++"}, []string{"C++ compiler not found (g++)", "Install it, or set its path in Settings → Languages"}},
		{py, Status{Program: "python3"}, []string{"Python interpreter not found (python3)"}},
		{java, Status{Program: "java"}, []string{"JDK not found (java)"}},
		{cpp, Status{Program: "/opt/gcc/bin/g++", Custom: true}, []string{"C++ compiler not found at /opt/gcc/bin/g++", "clear it to use the usual one"}},
	} {
		got := MissingMessage(c.def, c.st)
		for _, w := range c.want {
			if !strings.Contains(got, w) {
				t.Errorf("MissingMessage = %q, want it to contain %q", got, w)
			}
		}
	}
}
