package settings

import (
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"milli/internal/api"
)

var testLangs = map[string]string{"c": "-O2", "python": ""}

// newStoreWith opens a store whose folder already holds files (name → content), as left
// by an older Milli or edited by hand.
func newStoreWith(t *testing.T, files map[string]string) (*Store, error) {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "milli")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	for name, content := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return NewStore(dir, filepath.Join(dir, "state"), testLangs)
}

func newTestStore(t *testing.T) *Store {
	t.Helper()
	dir := t.TempDir()
	s, err := NewStore(filepath.Join(dir, "milli"), filepath.Join(dir, "state"), testLangs)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestSettingsLoadMerge(t *testing.T) {
	tests := []struct {
		name  string
		file  string // settings.toml content; "" = missing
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
			file: "[editor]\nfont_size = 20\n",
			check: func(t *testing.T, s api.Settings) {
				if s.Editor.FontSize != 20 || s.Editor.TabSize != 4 || s.Editor.Theme != "dark" || s.Editor.Engine != "monaco" {
					t.Fatalf("bad merge: %+v", s.Editor)
				}
			},
		},
		{
			name: "invalid values repaired: numbers clamped, the rest default",
			file: "[editor]\nfont_size = 99\ntheme = 'purple'\ntab_size = 3\nengine = 'emacs'\n[limits]\nmemory_limit_mb = 1\noutput_limit_mb = 0\n",
			check: func(t *testing.T, s api.Settings) {
				if s.Editor.FontSize != 32 || s.Editor.Theme != "dark" || s.Editor.TabSize != 4 || s.Editor.Engine != "monaco" {
					t.Fatalf("not repaired: %+v", s.Editor)
				}
				if s.Limits.MemoryLimitMB != 16 || s.Limits.OutputLimitMB != 1 {
					t.Fatalf("limits not repaired: %+v", s.Limits)
				}
			},
		},
		{
			name: "user flags kept, new language added, unknown kept",
			file: "[languages.c]\nflags = '-O0'\n[languages.rust]\nflags = '-g'\n",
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
			file: "[editor.color_themes]\nmonaco = 'dark-2026'\nace = 'tomorrow_night'\nvim = 'x'\nprism = 'Bad Id!'\n",
			check: func(t *testing.T, s api.Settings) {
				want := map[string]string{"monaco": "dark-2026", "ace": "tomorrow_night"}
				if !maps.Equal(s.Editor.ColorThemes, want) {
					t.Fatalf("colorThemes = %v", s.Editor.ColorThemes)
				}
			},
		},
		{
			name: "missing color themes become an empty map",
			file: "[editor]\nfont_size = 14\n",
			check: func(t *testing.T, s api.Settings) {
				if s.Editor.ColorThemes == nil || len(s.Editor.ColorThemes) != 0 {
					t.Fatalf("colorThemes = %#v", s.Editor.ColorThemes)
				}
			},
		},
		{
			name: "an engine Milli doesn't know falls back to the default",
			file: "[editor]\nengine = 'codejar'\nsmooth_caret = true\n",
			check: func(t *testing.T, s api.Settings) {
				if s.Editor.Engine != "monaco" || !s.Editor.SmoothCaret {
					t.Fatalf("engine: %+v", s.Editor)
				}
			},
		},
		{
			name: "empty flags preserved (not replaced by default)",
			file: "[languages.c]\nflags = ''\n",
			check: func(t *testing.T, s api.Settings) {
				if s.Languages["c"].Flags != "" {
					t.Fatalf("empty flags overwritten: %q", s.Languages["c"].Flags)
				}
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			files := map[string]string{}
			if tt.file != "" {
				files[settingsFile] = tt.file
			}
			st, err := newStoreWith(t, files)
			if err != nil {
				t.Fatal(err)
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
	if err := os.WriteFile(filepath.Join(st.Dir(), settingsFile), []byte("[editor]\nfont_size = 12\ntheme = dark\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := st.Settings()
	if err == nil || !strings.Contains(err.Error(), "settings.toml, line 3 column 9") || !strings.HasSuffix(err.Error(), "(text needs quotes: theme = 'dark')") {
		t.Fatalf("want the place of the mistake: %v", err)
	}
	// Saving from the page doesn't overwrite the hand edit: it says what to fix.
	if _, err := st.SaveSettings(Defaults(testLangs)); err == nil || !strings.Contains(err.Error(), "line 3") {
		t.Fatalf("save over a broken file: %v", err)
	}
	if data, _ := os.ReadFile(filepath.Join(st.Dir(), settingsFile)); !strings.Contains(string(data), "theme = dark") {
		t.Fatalf("the hand edit was overwritten:\n%s", data)
	}
}

// Settings are saved as TOML that reads well and loads back the same.
func TestQuoteHint(t *testing.T) {
	for line, want := range map[string]string{
		"theme = dark":               " (text needs quotes: theme = 'dark')",
		"engine = ace # mine":        " (text needs quotes: engine = 'ace')",
		"font_family = Adwaita Mono": " (text needs quotes: font_family = 'Adwaita Mono')",
		"word_wrap = true":           "",
		"font_size = 1x":             "",
		"[editor":                    "",
	} {
		if got := quoteHint([]byte("a = 1\n"+line+"\n"), 2); got != want {
			t.Errorf("%q: %q, want %q", line, got, want)
		}
	}
}

func TestSettingsTOML(t *testing.T) {
	st := newTestStore(t)
	want := Defaults(testLangs)
	want.Editor.FontSize = 9
	want.Editor.FontFamily = "Adwaita Mono"
	want.Editor.ColorThemes = map[string]string{"monaco": "dark-2026"}
	want.Keybindings = map[string]string{"toggleTimer": "Alt+Shift+T"}
	ls := want.Languages["c"]
	ls.Skip = []string{"*/uv/*"}
	ls.Paths = []string{"/opt/gcc/bin/gcc"}
	want.Languages["c"] = ls
	saved, err := st.SaveSettings(want)
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(st.Dir(), "settings.toml"))
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	for _, part := range []string{"# Milli settings.", "[editor]\n# 8 to 32\nfont_size = 9\n", "font_family = 'Adwaita Mono'", "[editor.color_themes]\nmonaco = 'dark-2026'", "[languages.c]", "skip = ['*/uv/*']", "[limits]\n# 16 to 1048576\nmemory_limit_mb = 1024", "[keybindings]\ntoggleTimer = 'Alt+Shift+T'"} {
		if !strings.Contains(text, part) {
			t.Errorf("settings.toml lacks %q:\n%s", part, text)
		}
	}
	got, err := st.Settings()
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, saved) {
		t.Errorf("loaded back:\n%+v\nsaved:\n%+v", got, saved)
	}

	// Hand-edited, with double quotes and comments: read as written.
	edited := "# mine\n[editor]\nfont_size = 20 # bigger\ntheme = \"light\"\n\n[languages.python]\nflags = \"-X dev\"\nskip = [\"uv\", \".venv\"]\n"
	if err := os.WriteFile(filepath.Join(st.Dir(), "settings.toml"), []byte(edited), 0o600); err != nil {
		t.Fatal(err)
	}
	got, err = st.Settings()
	if err != nil {
		t.Fatal(err)
	}
	if got.Editor.FontSize != 20 || got.Editor.Theme != "light" || got.Editor.TabSize != 4 || got.Languages["python"].Flags != "-X dev" || !slices.Equal(got.Languages["python"].Skip, []string{"uv", ".venv"}) || got.Languages["c"].Flags != "-O2" {
		t.Errorf("hand-edited settings: %+v %+v", got.Editor, got.Languages)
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
		{"engine prism (dropped)", func(s *api.Settings) { s.Editor.Engine = "prism" }, true},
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
		{"accent ok", func(s *api.Settings) { s.Editor.Accent = "#3FB8AF" }, false},
		{"accent short form", func(s *api.Settings) { s.Editor.Accent = "#3fb" }, true},
		{"accent css injection", func(s *api.Settings) { s.Editor.Accent = "#3fb8af; color: red" }, true},
		{"app font ok", func(s *api.Settings) { s.Editor.UIFont = "IBM Plex Sans" }, false},
		{"app font css injection", func(s *api.Settings) { s.Editor.UIFont = `x"; }` }, true},
		{"status bar hidden ok", func(s *api.Settings) { s.Editor.StatusBarHidden = []string{"engine", "font-size"} }, false},
		{"status bar hidden bad id", func(s *api.Settings) { s.Editor.StatusBarHidden = []string{"Engine!"} }, true},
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

func TestTokenStable(t *testing.T) {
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
}

// patched changes the state and reads it back.
func patched(st *Store, p api.StatePatch) (api.State, error) {
	if err := st.PatchState(p); err != nil {
		return api.State{}, err
	}
	return st.State()
}

func TestPatchState(t *testing.T) {
	st := newTestStore(t)
	h := 300
	if err := st.PatchState(api.StatePatch{
		StdinHeight:       &h,
		LanguageOverrides: map[string]string{"/a/x.c": "cpp", "/a/y.txt": "python"},
	}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetLastFolder("/a"); err != nil {
		t.Fatal(err)
	}
	yes := true
	if err := st.PatchState(api.StatePatch{OutputCollapsed: &yes}); err != nil {
		t.Fatal(err)
	}
	got, err := patched(st, api.StatePatch{LanguageOverrides: map[string]string{"/a/x.c": ""}})
	if err != nil {
		t.Fatal(err)
	}
	if !got.OutputCollapsed || got.StdinCollapsed {
		t.Fatalf("collapse flags wrong: %+v", got)
	}
	if got.StdinHeight != 300 || got.LastFolder != "/a" {
		t.Fatalf("state lost fields: %+v", got)
	}
	if _, ok := got.LanguageOverrides["/a/x.c"]; ok {
		t.Fatal("override not removed")
	}
	if got.LanguageOverrides["/a/y.txt"] != "python" {
		t.Fatal("other override lost")
	}
}

// Quick Open's recent files: kept for the recent folders only, relative, at most 20 each.
func TestRecentFiles(t *testing.T) {
	st := newTestStore(t)
	if err := st.SetLastFolder("/a"); err != nil {
		t.Fatal(err)
	}
	many := []string{"x.c", "x.c", "/etc/passwd", ""}
	for i := range 30 {
		many = append(many, fmt.Sprintf("f%d.py", i))
	}
	got, err := patched(st, api.StatePatch{RecentFiles: map[string][]string{"/a": many, "/tmp/milli-123": {"t.py"}}})
	if err != nil {
		t.Fatal(err)
	}
	if list := got.RecentFiles["/a"]; len(list) != 20 || list[0] != "x.c" || list[1] != "f0.py" {
		t.Errorf("recent files of /a: %v", list)
	}
	if _, ok := got.RecentFiles["/tmp/milli-123"]; ok {
		t.Error("kept the recent files of a folder that isn't a recent one")
	}
	if got, _ = patched(st, api.StatePatch{RecentFiles: map[string][]string{"/a": {}}}); len(got.RecentFiles) != 0 {
		t.Errorf("an empty list doesn't remove it: %v", got.RecentFiles)
	}
}

func TestExpandedFolders(t *testing.T) {
	st := newTestStore(t)
	if err := st.SetLastFolder("/a"); err != nil {
		t.Fatal(err)
	}
	many := []string{"src", "src", "/etc", "", "src/util"}
	for i := range 600 {
		many = append(many, fmt.Sprintf("d%d", i))
	}
	got, err := patched(st, api.StatePatch{ExpandedFolders: map[string][]string{"/a": many, "/tmp/milli-123": {"x"}}})
	if err != nil {
		t.Fatal(err)
	}
	if list := got.ExpandedFolders["/a"]; len(list) != 500 || list[0] != "src" || list[1] != "src/util" {
		t.Errorf("open folders of /a: %d, %v", len(list), list[:3])
	}
	if _, ok := got.ExpandedFolders["/tmp/milli-123"]; ok {
		t.Error("kept the open folders of a folder that isn't a recent one")
	}
	if again, _ := st.State(); len(again.ExpandedFolders["/a"]) != 500 {
		t.Error("not saved")
	}
	if got, _ = patched(st, api.StatePatch{ExpandedFolders: map[string][]string{"/a": {}}}); len(got.ExpandedFolders) != 0 {
		t.Errorf("an empty list doesn't remove it: %v", got.ExpandedFolders)
	}
}

func TestOpenFiles(t *testing.T) {
	st := newTestStore(t)
	if err := st.SetLastFolder("/a"); err != nil {
		t.Fatal(err)
	}
	files := []api.OpenFile{
		{Path: "x.cpp", Case: 2},
		{Path: "x.cpp"},
		{Path: "/etc/passwd"},
		{Path: ""},
		{Path: "y.py", Case: 999},
	}
	for i := range api.MaxOpenFiles + 5 {
		files = append(files, api.OpenFile{Path: fmt.Sprintf("f%d.py", i)})
	}
	err := st.PatchState(api.StatePatch{OpenFiles: map[string]api.OpenFiles{
		"/a":             {Files: files, Active: "y.py"},
		"":               {Files: []api.OpenFile{{Path: "scratch.py"}}, Active: "gone.py"},
		"/tmp/milli-123": {Files: []api.OpenFile{{Path: "t.py"}}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	got, err := st.State() // read back from the file
	if err != nil {
		t.Fatal(err)
	}
	a := got.OpenFiles["/a"]
	if len(a.Files) != api.MaxOpenFiles || a.Active != "y.py" {
		t.Fatalf("open files of /a: %d, active %q", len(a.Files), a.Active)
	}
	if a.Files[0] != (api.OpenFile{Path: "x.cpp", Case: 2}) {
		t.Errorf("first file: %+v", a.Files[0])
	}
	if y := a.Files[1]; y.Path != "y.py" || y.Case != api.MaxTestCases-1 {
		t.Errorf("y.py: case %d", y.Case)
	}
	if tmp := got.OpenFiles[""]; len(tmp.Files) != 1 || tmp.Active != "" {
		t.Errorf("temporary files: %+v", tmp)
	}
	if _, ok := got.OpenFiles["/tmp/milli-123"]; ok {
		t.Error("kept the open files of a folder that isn't a recent one")
	}
	if got, _ = patched(st, api.StatePatch{OpenFiles: map[string]api.OpenFiles{"/a": {}}}); len(got.OpenFiles) != 1 {
		t.Errorf("no files doesn't remove it: %v", got.OpenFiles)
	}
}

func TestPatchStateTimer(t *testing.T) {
	st := newTestStore(t)
	got, err := patched(st, api.StatePatch{Timer: &api.Timer{Shown: "timer", StartedAt: 1700000000000, Stopwatch: 5000, Timer: 7000, Length: 30 * 60 * 1000}})
	if err != nil {
		t.Fatal(err)
	}
	want := api.Timer{Shown: "timer", StartedAt: 1700000000000, Stopwatch: 5000, Timer: 7000, Length: 30 * 60 * 1000}
	if got.Timer != want {
		t.Fatalf("timer = %+v", got.Timer)
	}
	// Other changes keep it; nonsense is put back in range.
	h := 200
	if got, _ = patched(st, api.StatePatch{StdinHeight: &h}); got.Timer != want {
		t.Fatalf("timer lost: %+v", got.Timer)
	}
	got, _ = patched(st, api.StatePatch{Timer: &api.Timer{Shown: "bogus", StartedAt: -5, Stopwatch: 1 << 50, Timer: -1, Length: -1}})
	if got.Timer != (api.Timer{Shown: "stopwatch", Stopwatch: maxTimer}) {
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
	if err := os.WriteFile(filepath.Join(st.Dir(), configFile), []byte("port = 8080\n"), 0o600); err != nil {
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
	for i := range maxRecentFolders + 5 {
		if err := st.SetLastFolder(fmt.Sprintf("/f%d", i)); err != nil {
			t.Fatal(err)
		}
	}
	if got, _ = st.State(); len(got.RecentFolders) != maxRecentFolders || got.RecentFolders[0] != fmt.Sprintf("/f%d", maxRecentFolders+4) {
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
	got := Normalize(api.Settings{Languages: map[string]api.LanguageSettings{
		"java": {Paths: []string{" /opt/jdk/bin/java ", "/opt/jdk/bin/java", "", "bad/relative"}, Program: "/opt/jdk/bin/java"},
	}}, nil).Languages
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
	st.Languages["python"] = api.LanguageSettings{Paths: make([]string, Rules.MaxToolPaths+1)}
	for i := range st.Languages["python"].Paths {
		st.Languages["python"].Paths[i] = "/p"
	}
	if err := Validate(st); err == nil || !strings.Contains(err.Error(), "at most") {
		t.Fatalf("too many paths: %v", err)
	}
}

// A hand-edited accent: a bad one falls back to the default, a good one is kept in lower case.
func TestNormalizeAccent(t *testing.T) {
	s := Defaults(testLangs)
	s.Editor.Accent = "teal"
	if got := Normalize(s, testLangs).Editor.Accent; got != defaultAccent {
		t.Fatalf("bad accent: %q", got)
	}
	s.Editor.Accent = "#3FB8AF"
	if got := Normalize(s, testLangs).Editor.Accent; got != "#3fb8af" {
		t.Fatalf("good accent: %q", got)
	}
}

// Hidden status bar items: duplicates and bad ids are dropped from a hand-edited file.
func TestNormalizeStatusBarHidden(t *testing.T) {
	s := Defaults(testLangs)
	s.Editor.StatusBarHidden = []string{"engine", "engine", "Bad Id", "theme"}
	got := Normalize(s, testLangs).Editor.StatusBarHidden
	if strings.Join(got, ",") != "engine,theme" {
		t.Fatalf("got %v", got)
	}
}

// The terminal's font size is its own: 14 by default, clamped into range when edited by hand.
func TestNormalizeTerminalFontSize(t *testing.T) {
	s := Defaults(testLangs)
	if s.Terminal.FontSize != defaultFontSize {
		t.Fatalf("default: %d", s.Terminal.FontSize)
	}
	s.Editor.FontSize = 18
	for in, want := range map[int]int{12: 12, 0: 8, 99: 32} {
		s.Terminal.FontSize = in
		if got := Normalize(s, testLangs).Terminal.FontSize; got != want {
			t.Fatalf("terminal font size %d became %d, want %d", in, got, want)
		}
	}
}

// Showing every test case at once is remembered.
func TestCasesAllShown(t *testing.T) {
	st := newTestStore(t)
	on := true
	got, err := patched(st, api.StatePatch{CasesAllShown: &on})
	if err != nil || !got.CasesAllShown {
		t.Fatalf("got %v, %v", got.CasesAllShown, err)
	}
}

// The heights the test case boxes were dragged to are remembered, kept in range.
func TestCaseHeights(t *testing.T) {
	st := newTestStore(t)
	got, err := patched(st, api.StatePatch{CaseHeights: &api.CaseHeights{Note: 60, Input: 240, Expected: -5}})
	if err != nil || got.CaseHeights != (api.CaseHeights{Note: 60, Input: 240}) {
		t.Fatalf("got %+v, %v", got.CaseHeights, err)
	}
}

// How the case's card and its result share the Tests panel is remembered, kept in range.
func TestCasePanel(t *testing.T) {
	st := newTestStore(t)
	got, err := patched(st, api.StatePatch{CasePanel: &api.CasePanel{CardHeight: -3, CardFolded: true}})
	if err != nil || got.CasePanel != (api.CasePanel{CardFolded: true}) {
		t.Fatalf("got %+v, %v", got.CasePanel, err)
	}
	got, err = patched(st, api.StatePatch{CasePanel: &api.CasePanel{CardHeight: 260, ResultFolded: true}})
	if err != nil || got.CasePanel != (api.CasePanel{CardHeight: 260, ResultFolded: true}) {
		t.Fatalf("got %+v, %v", got.CasePanel, err)
	}
}

func TestStdin(t *testing.T) {
	st := newTestStore(t)
	for _, f := range []string{"/a", "/b"} {
		if err := st.SetLastFolder(f); err != nil {
			t.Fatal(err)
		}
	}
	open := func(folder string, paths ...string) {
		files := []api.OpenFile{}
		for _, p := range paths {
			files = append(files, api.OpenFile{Path: p})
		}
		if err := st.PatchState(api.StatePatch{OpenFiles: map[string]api.OpenFiles{folder: {Files: files}}}); err != nil {
			t.Fatal(err)
		}
	}
	set := func(folder, path, text string) error {
		return st.SetStdin(api.SaveStdin{Folder: folder, Path: path, Text: text})
	}
	open("/a", "x.cpp", "y.py")
	big := strings.Repeat("1", api.MaxTestBytes)
	for _, s := range []struct{ folder, path, text string }{{"/a", "x.cpp", "1 2\n"}, {"/a", "y.py", big}, {"", "t.py", "t"}, {"/b", "z.c", "z"}} {
		if err := set(s.folder, s.path, s.text); err != nil {
			t.Fatalf("%s %s: %v", s.folder, s.path, err)
		}
	}
	if got := st.Stdin("/a"); len(got) != 2 || got["x.cpp"] != "1 2\n" || got["y.py"] != big {
		t.Fatalf("/a: %d texts", len(got))
	}
	if got := st.Stdin(""); got["t.py"] != "t" {
		t.Fatalf("temporary files: %v", got)
	}

	// Refused: too large, a path that isn't relative. Not kept: a folder that isn't recent.
	if err := set("/a", "x.cpp", big+"1"); !errors.Is(err, ErrStdinTooLarge) {
		t.Errorf("too large: %v", err)
	}
	if err := set("/a", "/etc/passwd", "x"); !errors.Is(err, ErrInvalid) {
		t.Errorf("absolute path: %v", err)
	}
	if err := set("/c", "x.py", "x"); err != nil || len(st.Stdin("/c")) != 0 {
		t.Errorf("a folder that isn't recent: %v, %v", err, st.Stdin("/c"))
	}

	// "" removes a text; closing a tab drops its text; a folder no longer recent loses its texts.
	if err := set("/a", "x.cpp", ""); err != nil || len(st.Stdin("/a")) != 1 {
		t.Fatalf("removed: %v, %d left", err, len(st.Stdin("/a")))
	}
	open("/a", "x.cpp")
	if got := st.Stdin("/a"); len(got) != 0 {
		t.Fatalf("closed tab's text kept: %v", got)
	}
	for i := range maxRecentFolders {
		if err := st.SetLastFolder(fmt.Sprintf("/new%d", i)); err != nil {
			t.Fatal(err)
		}
	}
	if got := st.Stdin("/b"); len(got) != 0 {
		t.Fatalf("a folder gone from the recent ones kept its texts: %v", got)
	}
	if got := st.Stdin(""); got["t.py"] != "t" {
		t.Fatalf("temporary files' texts went: %v", got)
	}
	if entries, _ := os.ReadDir(filepath.Join(st.StateDir(), foldersDir)); len(entries) != 1 {
		t.Fatalf("stdin files left: %d", len(entries))
	}
}

// A settings.toml that's a link (into a dotfiles folder) stays one: the file there changes.
func TestSaveSettingsThroughALink(t *testing.T) {
	st := newTestStore(t)
	dotfiles := filepath.Join(t.TempDir(), "settings.toml")
	if err := os.WriteFile(dotfiles, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(st.Dir(), settingsFile)
	_ = os.Remove(link)
	if err := os.Symlink(dotfiles, link); err != nil {
		t.Fatal(err)
	}
	settings, err := st.Settings()
	if err != nil {
		t.Fatal(err)
	}
	settings.Editor.FontSize = 19
	if _, err := st.SaveSettings(settings); err != nil {
		t.Fatal(err)
	}
	if to, err := os.Readlink(link); err != nil || to != dotfiles {
		t.Fatalf("the link: %q, %v", to, err)
	}
	if data, _ := os.ReadFile(dotfiles); !strings.Contains(string(data), "19") {
		t.Fatalf("the file it leads to:\n%s", data)
	}
}

// The folders' files of a newer Milli stay, whatever this one makes of its state.toml.
func TestNewerStateKeepsItsFolders(t *testing.T) {
	st := newTestStore(t)
	folders := filepath.Join(st.StateDir(), foldersDir)
	if err := os.MkdirAll(folders, 0o700); err != nil {
		t.Fatal(err)
	}
	for path, text := range map[string]string{
		filepath.Join(st.StateDir(), stateFile):        "format = 99\n[[recent_folders]]\npath = '/a'\n",
		filepath.Join(st.StateDir(), folderName("/a")): "format = 99\nfolder = '/a'\n",
	} {
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.SetLastFolder("/b"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(st.StateDir(), folderName("/a"))); err != nil {
		t.Fatalf("/a's file: %v", err)
	}
}

func TestForgetLanguages(t *testing.T) {
	st := newTestStore(t)
	if _, err := patched(st, api.StatePatch{LanguageOverrides: map[string]string{"/gone/a": "c", "/w/b": "python"}}); err != nil {
		t.Fatal(err)
	}
	if err := st.ForgetLanguages(func(path string) bool { return strings.HasPrefix(path, "/gone/") }); err != nil {
		t.Fatal(err)
	}
	got, err := st.State()
	if err != nil || len(got.LanguageOverrides) != 1 || got.LanguageOverrides["/w/b"] != "python" {
		t.Fatalf("%v, %v", got.LanguageOverrides, err)
	}
}
