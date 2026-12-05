package settings

import (
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"milli/internal/api"
)

var testLangs = map[string]string{"c": "-O2", "python": ""}

func newTestStore(t *testing.T) *Store {
	t.Helper()
	s, err := NewStore(filepath.Join(t.TempDir(), "milli"), testLangs)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestSettingsLoadMerge(t *testing.T) {
	tests := []struct {
		name  string
		file  string // settings.json content; "" = missing
		check func(t *testing.T, s api.Settings)
	}{
		{
			name: "missing file gives defaults",
			check: func(t *testing.T, s api.Settings) {
				if s.Editor.FontSize != 14 || s.Editor.Theme != "dark" || s.Limits.MemoryLimitMB != 1024 || s.Limits.OutputLimitMB != 2 {
					t.Fatalf("unexpected defaults: %+v", s)
				}
				if s.Languages["c"].Flags != "-O2" {
					t.Fatalf("missing language default: %+v", s.Languages)
				}
				if s.Keybindings == nil || s.Editor.Minimap {
					t.Fatalf("keybindings must default to an empty map, minimap off: %+v", s)
				}
			},
		},
		{
			name: "partial file keeps other defaults",
			file: `{"editor":{"fontSize":20}}`,
			check: func(t *testing.T, s api.Settings) {
				if s.Editor.FontSize != 20 || s.Editor.TabSize != 4 || s.Editor.Theme != "dark" || s.Editor.Engine != "monaco" {
					t.Fatalf("bad merge: %+v", s.Editor)
				}
			},
		},
		{
			name: "invalid values repaired",
			file: `{"editor":{"fontSize":99,"theme":"purple","tabSize":3,"engine":"emacs"},"limits":{"memoryLimitMB":1,"outputLimitMB":0}}`,
			check: func(t *testing.T, s api.Settings) {
				if s.Editor.FontSize != 14 || s.Editor.Theme != "dark" || s.Editor.TabSize != 4 || s.Editor.Engine != "monaco" {
					t.Fatalf("not repaired: %+v", s.Editor)
				}
				if s.Limits.MemoryLimitMB != 1024 || s.Limits.OutputLimitMB != 2 {
					t.Fatalf("limits not repaired: %+v", s.Limits)
				}
			},
		},
		{
			name: "user flags kept, new language added, unknown kept",
			file: `{"languages":{"c":{"flags":"-O0"},"rust":{"flags":"-g"}}}`,
			check: func(t *testing.T, s api.Settings) {
				if s.Languages["c"].Flags != "-O0" {
					t.Fatalf("user flags lost: %+v", s.Languages)
				}
				if _, ok := s.Languages["python"]; !ok {
					t.Fatalf("new language missing: %+v", s.Languages)
				}
				if s.Languages["rust"].Flags != "-g" {
					t.Fatalf("unknown language dropped: %+v", s.Languages)
				}
			},
		},
		{
			name: "per-engine color themes kept, invalid entries dropped",
			file: `{"editor":{"colorTheme":"monokai","colorThemes":{"monaco":"dark-2026","ace":"tomorrow_night","vim":"x","prism":"Bad Id!"}}}`,
			check: func(t *testing.T, s api.Settings) {
				want := map[string]string{"monaco": "dark-2026", "ace": "tomorrow_night"}
				if !maps.Equal(s.Editor.ColorThemes, want) {
					t.Fatalf("colorThemes = %v", s.Editor.ColorThemes)
				}
			},
		},
		{
			name: "missing color themes become an empty map",
			file: `{"editor":{"fontSize":14}}`,
			check: func(t *testing.T, s api.Settings) {
				if s.Editor.ColorThemes == nil || len(s.Editor.ColorThemes) != 0 {
					t.Fatalf("colorThemes = %#v", s.Editor.ColorThemes)
				}
			},
		},
		{
			name: "renamed engine migrated",
			file: `{"editor":{"engine":"codejar","smoothCaret":true}}`,
			check: func(t *testing.T, s api.Settings) {
				if s.Editor.Engine != "prism" || !s.Editor.SmoothCaret {
					t.Fatalf("engine not migrated: %+v", s.Editor)
				}
			},
		},
		{
			name: "empty flags preserved (not replaced by default)",
			file: `{"languages":{"c":{"flags":""}}}`,
			check: func(t *testing.T, s api.Settings) {
				if s.Languages["c"].Flags != "" {
					t.Fatalf("empty flags overwritten: %q", s.Languages["c"].Flags)
				}
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			st := newTestStore(t)
			if tt.file != "" {
				if err := os.WriteFile(filepath.Join(st.Dir(), settingsFile), []byte(tt.file), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			got, err := st.Settings()
			if err != nil {
				t.Fatal(err)
			}
			tt.check(t, got)
		})
	}
}

func TestSettingsCorruptFile(t *testing.T) {
	st := newTestStore(t)
	if err := os.WriteFile(filepath.Join(st.Dir(), settingsFile), []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := st.Settings(); err == nil {
		t.Fatal("expected parse error")
	}
}

func TestValidate(t *testing.T) {
	ok := Defaults(testLangs)
	tests := []struct {
		name    string
		mutate  func(*api.Settings)
		wantErr bool
	}{
		{"defaults valid", func(*api.Settings) {}, false},
		{"font too small", func(s *api.Settings) { s.Editor.FontSize = 7 }, true},
		{"font max", func(s *api.Settings) { s.Editor.FontSize = 32 }, false},
		{"bad theme", func(s *api.Settings) { s.Editor.Theme = "blue" }, true},
		{"color theme per engine", func(s *api.Settings) {
			s.Editor.ColorThemes = map[string]string{"monaco": "dark-2026", "ace": "tomorrow_night", "codemirror": "default"}
		}, false},
		{"color theme unknown engine", func(s *api.Settings) { s.Editor.ColorThemes = map[string]string{"vim": "default"} }, true},
		{"color theme bad id", func(s *api.Settings) { s.Editor.ColorThemes = map[string]string{"monaco": `x"y`} }, true},
		{"color theme empty id", func(s *api.Settings) { s.Editor.ColorThemes = map[string]string{"monaco": ""} }, true},
		{"bad tab size", func(s *api.Settings) { s.Editor.TabSize = 3 }, true},
		{"engine codemirror", func(s *api.Settings) { s.Editor.Engine = "codemirror" }, false},
		{"engine ace", func(s *api.Settings) { s.Editor.Engine = "ace" }, false},
		{"engine prism", func(s *api.Settings) { s.Editor.Engine = "prism" }, false},
		{"old engine id rejected on write", func(s *api.Settings) { s.Editor.Engine = "codejar" }, true},
		{"unknown engine", func(s *api.Settings) { s.Editor.Engine = "vim" }, true},
		{"empty engine", func(s *api.Settings) { s.Editor.Engine = "" }, true},
		{"font family ok", func(s *api.Settings) { s.Editor.FontFamily = "JetBrains Mono" }, false},
		{"font family default", func(s *api.Settings) { s.Editor.FontFamily = "" }, false},
		{"font family css injection", func(s *api.Settings) { s.Editor.FontFamily = `x"; } body { color: red` }, true},
		{"font family too long", func(s *api.Settings) { s.Editor.FontFamily = strings.Repeat("a", 101) }, true},
		{"keybinding ok", func(s *api.Settings) { s.Keybindings = map[string]string{"moveLineUp": "Mod+Shift+ArrowUp", "run": ""} }, false},
		{"keybinding bad id", func(s *api.Settings) { s.Keybindings = map[string]string{"bad id!": "Mod+K"} }, true},
		{"keybinding long combo", func(s *api.Settings) { s.Keybindings = map[string]string{"save": strings.Repeat("x", 65)} }, true},
		{"memory too low", func(s *api.Settings) { s.Limits.MemoryLimitMB = 8 }, true},
		{"output zero", func(s *api.Settings) { s.Limits.OutputLimitMB = 0 }, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s := ok
			tt.mutate(&s)
			if err := Validate(s); (err != nil) != tt.wantErr {
				t.Fatalf("Validate err = %v, wantErr %v", err, tt.wantErr)
			}
		})
	}
}

func TestSaveSettingsRoundTrip(t *testing.T) {
	st := newTestStore(t)
	s := Defaults(testLangs)
	s.Editor.Theme = "light"
	s.Languages["c"] = api.LanguageSettings{Flags: "-g"}
	if _, err := st.SaveSettings(s); err != nil {
		t.Fatal(err)
	}
	got, err := st.Settings()
	if err != nil {
		t.Fatal(err)
	}
	if got.Editor.Theme != "light" || got.Languages["c"].Flags != "-g" {
		t.Fatalf("round trip mismatch: %+v", got)
	}
	bad := s
	bad.Editor.FontSize = 1
	if _, err := st.SaveSettings(bad); err == nil {
		t.Fatal("expected validation error")
	}
}

func TestTokenStableAndRegenerate(t *testing.T) {
	st := newTestStore(t)
	a, err := st.Token()
	if err != nil {
		t.Fatal(err)
	}
	b, _ := st.Token()
	if a == "" || a != b {
		t.Fatalf("token not stable: %q vs %q", a, b)
	}
	info, err := os.Stat(filepath.Join(st.Dir(), tokenFile))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("token perms = %v, want 0600", info.Mode().Perm())
	}
	c, err := st.RegenerateToken()
	if err != nil {
		t.Fatal(err)
	}
	if c == a {
		t.Fatal("regenerated token equals old one")
	}
	d, _ := st.Token()
	if d != c {
		t.Fatal("regenerated token not persisted")
	}
}

func TestPatchState(t *testing.T) {
	st := newTestStore(t)
	w := 300
	if _, err := st.PatchState(api.StatePatch{
		ExplorerWidth:     &w,
		LanguageOverrides: map[string]string{"/a/x.c": "cpp", "/a/y.txt": "python"},
	}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetLastFolder("/a"); err != nil {
		t.Fatal(err)
	}
	yes := true
	console, bogus := "console", "bogus"
	if _, err := st.PatchState(api.StatePatch{IOPanelCollapsed: &yes, OutputCollapsed: &yes, IOMode: &console}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.PatchState(api.StatePatch{IOMode: &bogus}); err != nil {
		t.Fatal(err)
	}
	got, err := st.PatchState(api.StatePatch{LanguageOverrides: map[string]string{"/a/x.c": ""}})
	if err != nil {
		t.Fatal(err)
	}
	if !got.IOPanelCollapsed || !got.OutputCollapsed || got.StdinCollapsed || got.IOMode != "console" {
		t.Fatalf("collapse flags wrong: %+v", got)
	}
	if got.ExplorerWidth != 300 || got.LastFolder != "/a" {
		t.Fatalf("state lost fields: %+v", got)
	}
	if _, ok := got.LanguageOverrides["/a/x.c"]; ok {
		t.Fatal("override not removed")
	}
	if got.LanguageOverrides["/a/y.txt"] != "python" {
		t.Fatal("other override lost")
	}
}

func TestPatchStateTimer(t *testing.T) {
	st := newTestStore(t)
	got, err := st.PatchState(api.StatePatch{Timer: &api.Timer{Mode: "countdown", Duration: 30 * 60 * 1000, Elapsed: 5000, StartedAt: 1700000000000}})
	if err != nil {
		t.Fatal(err)
	}
	want := api.Timer{Mode: "countdown", Duration: 30 * 60 * 1000, Elapsed: 5000, StartedAt: 1700000000000}
	if got.Timer != want {
		t.Fatalf("timer = %+v", got.Timer)
	}
	// Other changes keep it; nonsense is put back in range.
	w := 200
	if got, _ = st.PatchState(api.StatePatch{ExplorerWidth: &w}); got.Timer != want {
		t.Fatalf("timer lost: %+v", got.Timer)
	}
	got, _ = st.PatchState(api.StatePatch{Timer: &api.Timer{Mode: "bogus", Duration: -1, Elapsed: 1 << 50, StartedAt: -5}})
	if got.Timer != (api.Timer{Mode: "stopwatch", Elapsed: maxTimer}) {
		t.Fatalf("timer not cleaned: %+v", got.Timer)
	}
}

func TestConfigDefaults(t *testing.T) {
	st := newTestStore(t)
	cfg, err := st.Config()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Port != DefaultPort {
		t.Fatalf("port = %d", cfg.Port)
	}
	if err := os.WriteFile(filepath.Join(st.Dir(), configFile), []byte(`{"port":8080}`), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, _ = st.Config()
	if cfg.Port != 8080 {
		t.Fatalf("port = %d, want 8080", cfg.Port)
	}
}

func TestRecentFolders(t *testing.T) {
	st := newTestStore(t)
	for _, p := range []string{"/a", "/b", "/a", "", "/c"} {
		if err := st.SetLastFolder(p); err != nil {
			t.Fatal(err)
		}
	}
	got, err := st.State()
	if err != nil {
		t.Fatal(err)
	}
	if got.LastFolder != "/c" || strings.Join(got.RecentFolders, ",") != "/c,/a,/b" {
		t.Fatalf("last %q recent %v", got.LastFolder, got.RecentFolders)
	}
	if err := st.SetLastFolder(""); err != nil {
		t.Fatal(err)
	}
	if got, _ = st.State(); got.LastFolder != "" || len(got.RecentFolders) != 3 {
		t.Fatalf("temporary choice changed recent: %+v", got)
	}
	for i := range MaxRecentFolders + 5 {
		if err := st.SetLastFolder(fmt.Sprintf("/f%d", i)); err != nil {
			t.Fatal(err)
		}
	}
	if got, _ = st.State(); len(got.RecentFolders) != MaxRecentFolders || got.RecentFolders[0] != fmt.Sprintf("/f%d", MaxRecentFolders+4) {
		t.Fatalf("recent not capped: %v", got.RecentFolders)
	}
}

func TestToolPathRules(t *testing.T) {
	for p, ok := range map[string]bool{
		"":                      true,
		"python3.12":            true,
		"/opt/jdk-25/bin/java":  true,
		"~/venvs/ml/bin/python": true,
		"./python":              false,
		"bin/python":            false,
		" /usr/bin/python3":     false,
		"/usr/bin/py\nthon":     false,
	} {
		if err := checkToolPath(p); (err == nil) != ok {
			t.Errorf("checkToolPath(%q) = %v, want ok=%v", p, err, ok)
		}
	}
}

func TestLanguagePathsAndPin(t *testing.T) {
	// An older settings file's single path becomes an added path, pinned.
	got := Normalize(api.Settings{Languages: map[string]api.LanguageSettings{
		"python": {Flags: "-u", Path: "~/venv/bin/python"},
		"java":   {Paths: []string{" /opt/jdk/bin/java ", "/opt/jdk/bin/java", "", "bad/relative"}, Program: "/opt/jdk/bin/java"},
	}}, nil).Languages
	py := got["python"]
	if !slices.Equal(py.Paths, []string{"~/venv/bin/python"}) || py.Program != "~/venv/bin/python" || py.Path != "" || py.Flags != "-u" {
		t.Fatalf("python = %+v", py)
	}
	if java := got["java"]; !slices.Equal(java.Paths, []string{"/opt/jdk/bin/java"}) || java.Program != "/opt/jdk/bin/java" {
		t.Fatalf("java = %+v (paths cleaned and deduplicated)", java)
	}

	skip := Normalize(api.Settings{Languages: map[string]api.LanguageSettings{
		"python": {Skip: []string{" ~/.local/share/uv/ ", "~/.local/share/uv", "*/uv/*", "uv", "~", "*", "/", "**/", "[x", "/opt/py"}},
	}}, nil).Languages["python"].Skip
	if !slices.Equal(skip, []string{"~/.local/share/uv", "*/uv/*", "uv", "/opt/py"}) {
		t.Fatalf("skip = %q (cleaned, deduplicated, no skip-everything or bad patterns)", skip)
	}

	st := Defaults(map[string]string{"python": ""})
	for _, bad := range []string{"*", "/**", "~/", "a/[x/b"} {
		st.Languages["python"] = api.LanguageSettings{Skip: []string{bad}}
		if err := Validate(st); err == nil || !strings.Contains(err.Error(), "languages.python.skip[0]") {
			t.Fatalf("skip %q: %v", bad, err)
		}
	}
	st.Languages["python"] = api.LanguageSettings{Skip: []string{"relative/dir", "*/uv/*", "~/.pyenv/versions/3.9*"}}
	if err := Validate(st); err != nil {
		t.Fatalf("patterns: %v", err)
	}
	st.Languages["python"] = api.LanguageSettings{Paths: []string{"relative/python"}}
	if err := Validate(st); err == nil || !strings.Contains(err.Error(), "languages.python.paths[0]") {
		t.Fatalf("relative added path: %v", err)
	}
	st.Languages["python"] = api.LanguageSettings{Paths: make([]string, MaxToolPaths+1)}
	for i := range st.Languages["python"].Paths {
		st.Languages["python"].Paths[i] = "/p"
	}
	if err := Validate(st); err == nil || !strings.Contains(err.Error(), "at most") {
		t.Fatalf("too many paths: %v", err)
	}
}
