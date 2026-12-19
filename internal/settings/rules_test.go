package settings

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"

	"milli/internal/api"
)

// Whatever a hand-edited file holds, Normalize makes settings that Validate accepts, so a
// page can always save what it was given. (Before the rules were one table, a long key
// combination loaded fine and then made every save fail.)
func TestNormalizeAlwaysValid(t *testing.T) {
	for i, breakIt := range brokenSettings {
		s := Defaults(testLangs)
		breakIt(&s)
		got := Normalize(s, testLangs)
		if err := Validate(got); err != nil {
			t.Errorf("case %d: Normalize left something Validate refuses: %v", i, err)
		}
		if again := Normalize(got, testLangs); !equalJSON(t, again, got) {
			t.Errorf("case %d: Normalize isn't stable", i)
		}
	}
}

// A shortcut edited by hand with a too-long key combination is dropped on load, and the
// settings can still be saved.
func TestHandEditedKeybindingDoesntBlockSaving(t *testing.T) {
	st, err := newStoreWith(t, map[string]string{settingsFile: "[keybindings]\nrun = '" + strings.Repeat("x", 70) + "'\nsave = 'Mod+S'\n"})
	if err != nil {
		t.Fatal(err)
	}
	got, err := st.Settings()
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := got.Keybindings["run"]; ok || got.Keybindings["save"] != "Mod+S" {
		t.Fatalf("keybindings = %v", got.Keybindings)
	}
	if _, err := st.SaveSettings(got); err != nil {
		t.Fatalf("saving what was loaded: %v", err)
	}
}

// Settings carry the version of the file they came from. A save based on an older
// version (the file was edited by hand, or saved from another page meanwhile) is refused,
// so the other change isn't overwritten.
func TestSaveSettingsVersion(t *testing.T) {
	st := newTestStore(t)
	first, err := st.Settings()
	if err != nil || first.Version != "none" {
		t.Fatalf("no file yet: version %q, %v", first.Version, err)
	}
	first.Editor.FontSize = 16
	saved, err := st.SaveSettings(first)
	if err != nil || saved.Version == "none" || saved.Version == "" {
		t.Fatalf("save: version %q, %v", saved.Version, err)
	}
	// Edited by hand: the page's copy is out of date.
	path := filepath.Join(st.Dir(), settingsFile)
	data, _ := os.ReadFile(path)
	if err := os.WriteFile(path, []byte(strings.Replace(string(data), "theme = 'dark'", "theme = 'light'", 1)), 0o600); err != nil {
		t.Fatal(err)
	}
	saved.Editor.FontSize = 18
	if _, err := st.SaveSettings(saved); !errors.Is(err, ErrChanged) {
		t.Fatalf("save over a hand edit: %v, want ErrChanged", err)
	}
	fresh, err := st.Settings()
	if err != nil || fresh.Editor.Theme != "light" || fresh.Editor.FontSize != 16 || fresh.Version == saved.Version {
		t.Fatalf("re-read: %+v %v", fresh.Editor, err)
	}
	fresh.Editor.FontSize = 18
	if got, err := st.SaveSettings(fresh); err != nil || got.Editor.Theme != "light" || got.Editor.FontSize != 18 {
		t.Fatalf("save on top: %+v %v", got.Editor, err)
	}
	// No version (a client that doesn't send one): saved without the check.
	fresh.Version = ""
	if _, err := st.SaveSettings(fresh); err != nil {
		t.Fatalf("save without a version: %v", err)
	}
}

// Parsed settings are kept, but an edit on disk is picked up at once.
func TestSettingsCacheSeesHandEdits(t *testing.T) {
	st := newTestStore(t)
	if _, err := st.SaveSettings(Defaults(testLangs)); err != nil {
		t.Fatal(err)
	}
	a, _ := st.Settings()
	a.Editor.ColorThemes["monaco"] = api.ThemePair{Dark: "changed"} // callers get a copy
	if b, _ := st.Settings(); b.Editor.ColorThemes["monaco"].Dark == "changed" {
		t.Fatal("a caller changed the cached settings")
	}
	path := filepath.Join(st.Dir(), settingsFile)
	data, _ := os.ReadFile(path)
	if err := os.WriteFile(path, []byte(strings.Replace(string(data), "font_size = 14", "font_size = 21", 1)), 0o600); err != nil {
		t.Fatal(err)
	}
	if got, _ := st.Settings(); got.Editor.FontSize != 21 {
		t.Fatalf("hand edit not seen: %d", got.Editor.FontSize)
	}
}

// Two Milli processes starting at once (the server and the tray) end up with one token.
func TestTokenCreatedOnce(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "milli")
	var stores []*Store
	for range 8 {
		st, err := NewStore(dir, nil)
		if err != nil {
			t.Fatal(err)
		}
		stores = append(stores, st)
	}
	tokens := make([]string, len(stores))
	var wg sync.WaitGroup
	for i, st := range stores {
		wg.Go(func() {
			tok, err := st.Token()
			if err != nil {
				t.Error(err)
			}
			tokens[i] = tok
		})
	}
	wg.Wait()
	for _, tok := range tokens {
		if tok == "" || tok != tokens[0] {
			t.Fatalf("tokens differ: %q", tokens)
		}
	}
	if again, _ := stores[0].Token(); again != tokens[0] {
		t.Fatal("token changed")
	}
}

// state.toml edited by hand is put right when read, the same way a page's changes are.
func TestStateCleanedOnLoad(t *testing.T) {
	st, err := newStoreWith(t, map[string]string{stateFile: `explorer_width = -5
io_panel_width = 99999
io_mode = 'bogus'
recent_folders = ['/a', 'relative', '/a', '/b']
`})
	if err != nil {
		t.Fatal(err)
	}
	got, err := st.State()
	if err != nil {
		t.Fatal(err)
	}
	if got.ExplorerWidth != 0 || got.IOPanelWidth != maxPanelSize || got.IOMode != "" || strings.Join(got.RecentFolders, ",") != "/a,/b" {
		t.Fatalf("state = %+v", got)
	}
}

func equalJSON(t *testing.T, a, b any) bool {
	t.Helper()
	ja, err1 := json.Marshal(a)
	jb, err2 := json.Marshal(b)
	if err1 != nil || err2 != nil {
		t.Fatal(err1, err2)
	}
	return string(ja) == string(jb)
}

// Autosave is on by default (a sign-out clears the page, unsaved edits too), and a
// settings.toml from before it existed gets the default.
func TestAutoSaveDefault(t *testing.T) {
	st := newTestStore(t)
	if err := os.WriteFile(filepath.Join(st.Dir(), settingsFile), []byte("[editor]\nfont_size = 15\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	s, err := st.Settings()
	if err != nil {
		t.Fatal(err)
	}
	if s.Editor.AutoSave != "delay" || s.Editor.AutoSaveDelay != DefaultAutoSaveDelay {
		t.Errorf("autosave = %q, %d ms", s.Editor.AutoSave, s.Editor.AutoSaveDelay)
	}
	if s.Editor.UIFontSize != defaultUIFontSize {
		t.Errorf("the app's font size = %d, want the default", s.Editor.UIFontSize)
	}
}

// Every setting has exactly one rule, under its own path: a new field in api.Settings
// without a rule (or a rule naming a field that's gone) fails here. And a rule's checks
// work on the field its path names.
func TestRulesCoverEverySetting(t *testing.T) {
	fields := settingPaths(reflect.TypeFor[api.Settings](), "")
	seen := map[string]bool{}
	for _, r := range rules {
		if seen[r.path] {
			t.Errorf("%s has two rules", r.path)
		}
		seen[r.path] = true
		if !slices.Contains(fields, r.path) {
			t.Errorf("rule %q: api.Settings has no such field", r.path)
		}
	}
	for _, f := range fields {
		if !seen[f] {
			t.Errorf("%s has no rule: add one to rules in rules.go", f)
		}
	}

	// A wrong value at the rule's path is put right by the rule's repair.
	def := Defaults(testLangs)
	for _, r := range rules {
		s := Defaults(testLangs)
		v, want := fieldAt(&s, r.path), fieldAt(&def, r.path).Interface()
		switch r.kind {
		case kindNumber:
			v.SetInt(int64(r.limits.Max) + 1000)
			want = r.limits.Max
		case kindChoice:
			if v.Kind() == reflect.Int {
				v.SetInt(-7)
			} else {
				v.SetString("not one of them")
			}
		case kindText:
			v.SetString("\x00{not allowed")
		default:
			continue
		}
		r.repair(&s, &def)
		if got := fieldAt(&s, r.path).Interface(); got != want {
			t.Errorf("%s: repair left %v, want %v (does the rule change another field?)", r.path, got, want)
		}
	}
}

// settingPaths lists the JSON paths of a settings type's leaf fields ("editor.fontSize"): its
// fields that aren't themselves groups of settings. Version isn't a setting.
func settingPaths(t reflect.Type, prefix string) []string {
	var out []string
	for f := range t.Fields() {
		name, _, _ := strings.Cut(f.Tag.Get("json"), ",")
		if name == "version" || name == "-" {
			continue
		}
		if f.Type.Kind() == reflect.Struct {
			out = append(out, settingPaths(f.Type, prefix+name+".")...)
		} else {
			out = append(out, prefix+name)
		}
	}
	return out
}

// fieldAt is the field of s at a JSON path ("terminal.fontSize").
func fieldAt(s *api.Settings, path string) reflect.Value {
	v := reflect.ValueOf(s).Elem()
	for name := range strings.SplitSeq(path, ".") {
		for f := range v.Type().Fields() {
			if tag, _, _ := strings.Cut(f.Tag.Get("json"), ","); tag == name {
				v = v.FieldByIndex(f.Index)
				break
			}
		}
	}
	return v
}

// brokenSettings break every kind of setting, as a hand edit could. The page's tests get
// them too, with what Normalize makes of each (NORMALIZE_EXAMPLES).
var brokenSettings = []func(*api.Settings){
	func(s *api.Settings) {
		s.Keybindings = map[string]string{"run": strings.Repeat("x", 70), "bad id": "K", "save": "Mod+S"}
	},
	func(s *api.Settings) {
		s.Editor = api.EditorSettings{FontSize: -3, Theme: "x", TabSize: 5, Engine: "", Accent: "red", UIFont: `"`, FontFamily: "{"}
	},
	func(s *api.Settings) {
		s.Editor.ColorThemes = map[string]api.ThemePair{"vim": {Dark: "x"}, "monaco": {Dark: "Bad!", Light: "light-plus"}}
		s.Editor.StatusBarHidden = []string{"A", "a", "a", strings.Repeat("b", 40)}
	},
	func(s *api.Settings) { s.Limits = api.LimitSettings{MemoryLimitMB: 1 << 30, OutputLimitMB: -1} },
	func(s *api.Settings) {
		s.Terminal = api.TerminalSettings{Mode: "x", FontSize: 1000, ColorTheme: "x", CursorStyle: "x", Scrollback: 1, Shell: "a\nb", FontFamily: ";"}
	},
	func(s *api.Settings) {
		s.Languages["python"] = api.LanguageSettings{Program: "rel/x", Paths: []string{"", " /a ", "/a", "b/c"}, Skip: []string{"*", "[x", "~/uv/"}}
		for range Rules.MaxToolPaths + 3 {
			ls := s.Languages["c"]
			ls.Paths = append(ls.Paths, "/opt/x"+strings.Repeat("y", len(ls.Paths)))
			s.Languages["c"] = ls
		}
	},
	func(s *api.Settings) {
		s.Editor.Accent = "#ABCDEF"
		s.Editor.AutoSave, s.Editor.AutoSaveDelay, s.Editor.UIFontSize = "sometimes", 5, 100
		s.Terminal.Shell, s.Terminal.ColorTheme, s.Terminal.Enabled = "  /bin/zsh -l  ", "nord", false
		s.Access.SignOutAfter = 99999
	},
	func(*api.Settings) {}, // nothing wrong
}
