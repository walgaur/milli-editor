package language

import (
	"reflect"
	"testing"
)

func TestParseFlags(t *testing.T) {
	tests := []struct {
		name    string
		in      string
		want    []string
		wantErr bool
	}{
		{"empty", "", nil, false},
		{"spaces only", "   \t ", nil, false},
		{"simple", "-std=c17 -O2 -Wall", []string{"-std=c17", "-O2", "-Wall"}, false},
		{"extra whitespace", "  -O2\t\t-Wall  ", []string{"-O2", "-Wall"}, false},
		{"double quotes", `-DMSG="hello world" -O2`, []string{"-DMSG=hello world", "-O2"}, false},
		{"single quotes", `-D'A B'`, []string{"-DA B"}, false},
		{"empty quoted arg", `"" x`, []string{"", "x"}, false},
		{"escaped space", `a\ b`, []string{"a b"}, false},
		{"escaped quote in double", `"say \"hi\""`, []string{`say "hi"`}, false},
		{"backslash literal in single", `'a\b'`, []string{`a\b`}, false},
		{"windows path kept", `-IC:\include\dir`, []string{`-IC:\include\dir`}, false},
		{"trailing backslash", `a\`, []string{`a\`}, false},
		{"unterminated double", `"abc`, nil, true},
		{"unterminated single", `'abc`, nil, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := ParseFlags(tt.in)
			if (err != nil) != tt.wantErr {
				t.Fatalf("ParseFlags(%q) err = %v, wantErr %v", tt.in, err, tt.wantErr)
			}
			if !tt.wantErr && !reflect.DeepEqual(got, tt.want) {
				t.Fatalf("ParseFlags(%q) = %q, want %q", tt.in, got, tt.want)
			}
		})
	}
}

func TestExpand(t *testing.T) {
	tests := []struct {
		name     string
		template []string
		vars     Vars
		want     []string
		wantErr  bool
	}{
		{
			name:     "compile with flags",
			template: []string{"{tool}", "{flags}", "-x", "c++", "{src}", "-o", "{out}"},
			vars:     Vars{Tool: []string{"g++"}, Flags: []string{"-O2", "-Wall"}, Src: "/t/a.cpp", Out: "/t/a"},
			want:     []string{"g++", "-O2", "-Wall", "-x", "c++", "/t/a.cpp", "-o", "/t/a"},
		},
		{
			name:     "no flags",
			template: []string{"{tool}", "{flags}", "{src}"},
			vars:     Vars{Tool: []string{"py", "-3"}, Src: "x.py"},
			want:     []string{"py", "-3", "x.py"},
		},
		{
			name:     "run output",
			template: []string{"{out}"},
			vars:     Vars{Out: "/t/a.exe"},
			want:     []string{"/t/a.exe"},
		},
		{
			name:     "the memory limit, before the flags",
			template: []string{"{tool}", "{memory}", "{flags}", "{src}"},
			vars:     Vars{Tool: []string{"java"}, Memory: []string{"-Xmx768m"}, Flags: []string{"-ea"}, Src: "a.java"},
			want:     []string{"java", "-Xmx768m", "-ea", "a.java"},
		},
		{
			name:     "helper included",
			template: []string{"{tool}", "-x", "c", "{src}", "{helper}", "-o", "{out}"},
			vars:     Vars{Tool: []string{"gcc"}, Src: "a.c", Helper: "h.c", Out: "a"},
			want:     []string{"gcc", "-x", "c", "a.c", "h.c", "-o", "a"},
		},
		{
			name:     "helper omitted",
			template: []string{"{tool}", "-x", "c", "{src}", "{helper}", "-o", "{out}"},
			vars:     Vars{Tool: []string{"gcc"}, Src: "a.c", Out: "a"},
			want:     []string{"gcc", "-x", "c", "a.c", "-o", "a"},
		},
		{
			name:     "libraries again after the source",
			template: []string{"{tool}", "{flags}", "{src}", "{libs}", "-o", "{out}"},
			vars:     Vars{Tool: []string{"gcc"}, Flags: []string{"-O2", "-lm", "-Llib", "-l:x.a"}, Src: "a.c", Out: "a"},
			want:     []string{"gcc", "-O2", "-lm", "-Llib", "-l:x.a", "a.c", "-lm", "-l:x.a", "-o", "a"},
		},
		{
			name:     "a program next to the tool, and the entry",
			template: []string{"{tool:javac}", "{entry}"},
			vars:     Vars{Tool: []string{"java"}, ToolDir: "/jdk/bin", Entry: "Main"},
			want:     []string{"/jdk/bin/javac", "Main"},
		},
		{name: "a program next to no tool", template: []string{"{tool:javac}"}, vars: Vars{}, wantErr: true},
		{name: "no entry", template: []string{"{entry}"}, vars: Vars{}, wantErr: true},
		{name: "missing tool", template: []string{"{tool}"}, vars: Vars{}, wantErr: true},
		{name: "unknown placeholder", template: []string{"{nope}"}, vars: Vars{}, wantErr: true},
		{name: "embedded placeholder", template: []string{"-o{out}"}, vars: Vars{Out: "x"}, wantErr: true},
		{name: "empty", template: []string{"{flags}"}, vars: Vars{}, wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := Expand(tt.template, tt.vars)
			if (err != nil) != tt.wantErr {
				t.Fatalf("Expand err = %v, wantErr %v", err, tt.wantErr)
			}
			if !tt.wantErr && !reflect.DeepEqual(got, tt.want) {
				t.Fatalf("Expand = %q, want %q", got, tt.want)
			}
		})
	}
}

func TestRegistry(t *testing.T) {
	r := MustDefault()

	tests := []struct {
		file   string
		wantID string
		found  bool
	}{
		{"main.c", "c", true},
		{"main.cpp", "cpp", true},
		{"MAIN.CPP", "cpp", true},
		{"a.cc", "cpp", true},
		{"script.py", "python", true},
		{"app.js", "javascript", true},
		{"mod.mjs", "javascript", true},
		{"old.cjs", "javascript", true},
		{"Main.java", "java", true},
		{"main.go", "go", true},
		{"dir.with.dots/readme", "", false},
		{"Makefile", "", false},
		{"notes.txt", "", false},
		{".bashrc", "", false},
	}
	for _, tt := range tests {
		t.Run(tt.file, func(t *testing.T) {
			d, ok := r.ByFileName(tt.file)
			if ok != tt.found || d.ID != tt.wantID {
				t.Fatalf("ByFileName(%q) = (%q, %v), want (%q, %v)", tt.file, d.ID, ok, tt.wantID, tt.found)
			}
		})
	}

	if _, ok := r.Get("cpp"); !ok {
		t.Fatal("Get(cpp) not found")
	}
	if _, ok := r.Get("rust"); ok {
		t.Fatal("Get(rust) unexpectedly found")
	}
	if got := len(r.All()); got != len(Definitions()) {
		t.Fatalf("All() returned %d, want %d", got, len(Definitions()))
	}
}

func TestNewRegistryRejectsInvalid(t *testing.T) {
	base := Definition{ID: "x", Name: "X", Extensions: []string{".x"}, Run: []string{"{tool}"}}
	tests := []struct {
		name string
		defs []Definition
	}{
		{"duplicate id", []Definition{base, base}},
		{"duplicate ext", []Definition{base, {ID: "y", Extensions: []string{".X"}, Run: []string{"y"}}}},
		{"empty id", []Definition{{Name: "n", Run: []string{"a"}}}},
		{"no run", []Definition{{ID: "z"}}},
		{"runs a build it doesn't make", []Definition{{ID: "z", Run: []string{"{out}"}}}},
		{"empty build step", []Definition{{ID: "z", Build: [][]string{{}}, Run: []string{"{out}"}}}},
		{"sibling not in Needs", []Definition{{ID: "z", Run: []string{"{tool:zc}"}}}},
		{"entry without Prepare", []Definition{{ID: "z", Run: []string{"{tool}", "{entry}"}}}},
		{"version pattern without a group", []Definition{{ID: "z", Run: []string{"{tool}"}, Toolchain: Toolchain{VersionPattern: `go\d+`}}}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if _, err := NewRegistry(tt.defs); err == nil {
				t.Fatal("expected error")
			}
		})
	}
}
