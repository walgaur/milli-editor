package settings

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"milli/internal/api"
	"milli/internal/tomldoc"
)

// Each file's keys are kept for its format: adding, renaming or retyping a key without
// bumping the format fails here (an older Milli would save over the new keys).
func TestFormatKeys(t *testing.T) {
	for name, typ := range map[string]reflect.Type{
		settingsFile: reflect.TypeFor[api.Settings](),
		stateFile:    reflect.TypeFor[api.State](),
		foldersDir:   reflect.TypeFor[folderFile](), // folders/<hash>.toml
	} {
		path := filepath.Join("testdata", strings.TrimSuffix(name, ".toml")+".keys")
		if *update {
			if err := os.WriteFile(path, []byte(tomldoc.KeysFile(formats[name], typ)), 0o644); err != nil {
				t.Fatal(err)
			}
			continue
		}
		kept, _ := os.ReadFile(path)
		if msg := tomldoc.CheckKeys(name, formats[name], typ, string(kept)); msg != "" {
			t.Error(msg)
		}
	}
}

func TestSettingsFormat(t *testing.T) {
	st := newTestStore(t)
	path := filepath.Join(st.Dir(), settingsFile)
	saved, err := st.SaveSettings(Defaults(testLangs))
	if err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(path); !strings.Contains(string(data), "\n\nformat = 2\n\n[") {
		t.Fatalf("no format line on top:\n%.300s", data)
	}

	// A bad value: the default is used, runs go on, and the file isn't saved over.
	put := func(text string) {
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	put("format = 1\n[limits]\nmemory_limit_mb = 'lots'\noutput_limit_mb = 3\n")
	got, err := st.Settings()
	if err != nil || got.Limits.MemoryLimitMB != defaultMemoryMB || got.Limits.OutputLimitMB != 3 ||
		!strings.Contains(got.Problem, "limits.memory_limit_mb") {
		t.Fatalf("bad value: %+v, problem %q, %v", got.Limits, got.Problem, err)
	}
	got.Problem, got.Version = "", ""
	if _, err := st.SaveSettings(got); !errors.Is(err, ErrNotSaved) {
		t.Fatalf("saved over a bad value: %v", err)
	}
	if data, _ := os.ReadFile(path); !strings.Contains(string(data), "'lots'") {
		t.Fatal("the file was changed")
	}

	// Written by a newer Milli: read as far as it can be, never saved over.
	put("format = 99\n[editor]\nfont_size = 20\nsomething_new = true\n")
	if got, err = st.Settings(); err != nil || got.Editor.FontSize != 20 || !strings.Contains(got.Problem, "newer Milli") {
		t.Fatalf("newer: font %d, problem %q, %v", got.Editor.FontSize, got.Problem, err)
	}
	if _, err := st.SaveSettings(saved); !errors.Is(err, ErrNotSaved) {
		t.Fatalf("saved over a newer file: %v", err)
	}

	// Fixed by hand: saved again.
	put("[editor]\nfont_size = 18\n")
	if got, err = st.Settings(); err != nil || got.Problem != "" {
		t.Fatalf("fixed: %q, %v", got.Problem, err)
	}
	got.Version = ""
	if _, err := st.SaveSettings(got); err != nil {
		t.Fatalf("save after the fix: %v", err)
	}
}

func TestStateFormat(t *testing.T) {
	st := newTestStore(t)
	path := filepath.Join(st.StateDir(), stateFile)
	put := func(text string) {
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	// A bad value is left at its default; the next save puts it right.
	put("stdin_height = 'high'\nlast_folder = '/a'\n")
	got, err := st.State()
	if err != nil || got.StdinHeight != 0 || got.LastFolder != "/a" {
		t.Fatalf("bad value: %d %q, %v", got.StdinHeight, got.LastFolder, err)
	}
	h := 250
	if err := st.PatchState(api.StatePatch{StdinHeight: &h}); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(path); !strings.Contains(string(data), "format = 5\n") || !strings.Contains(string(data), "stdin_height = 250") {
		t.Fatalf("saved:\n%s", data)
	}

	// Written by a newer Milli: read, never saved over.
	newer := "format = 99\nstdin_height = 300\nsomething_new = 'kept'\n"
	put(newer)
	if got, err = st.State(); err != nil || got.StdinHeight != 300 {
		t.Fatalf("newer: %d, %v", got.StdinHeight, err)
	}
	if err := st.PatchState(api.StatePatch{StdinHeight: &h}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetLastFolder("/a"); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(path); string(data) != newer {
		t.Fatalf("a newer state.toml was saved over:\n%s", data)
	}
}

// Format 2 had one timer, a stopwatch or a countdown: its time goes to the one it was.
func TestStateTimerSplit(t *testing.T) {
	for _, c := range []struct {
		timer string
		want  api.Timer
	}{
		{"mode = 'countdown'\nduration = 60000\nelapsed = 1000\nstarted_at = 5", api.Timer{Shown: "timer", StartedAt: 5, Timer: 1000, Length: 60_000}},
		{"mode = 'stopwatch'\nduration = 60000\nelapsed = 1000\nstarted_at = 0", api.Timer{Shown: "stopwatch", Stopwatch: 1000, Length: 60_000}},
		{"", api.Timer{Shown: "stopwatch"}},
	} {
		st := newTestStore(t)
		text := "format = 2\nstdin_height = 250\n[timer]\n" + c.timer + "\n"
		if err := os.WriteFile(filepath.Join(st.StateDir(), stateFile), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		if got, err := st.State(); err != nil || got.Timer != c.want || got.StdinHeight != 250 {
			t.Errorf("%q: %+v, %v", c.timer, got.Timer, err)
		}
	}
}

// An older Milli kept state.toml (with every folder's parts), stdin/ and session.toml in
// the config folder: the first start moves them to the state folder, losing nothing.
func TestMoveLegacy(t *testing.T) {
	base := t.TempDir()
	cfg, stateDir := filepath.Join(base, "config"), filepath.Join(base, "state")
	write := func(name, text string) {
		p := filepath.Join(cfg, name)
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write(stateFile, `format = 1
last_folder = '/a'
recent_folders = ['/a', '/b']
explorer_width = 280
stdin_height = 90
[timer]
mode = 'countdown'
duration = 60000
elapsed = 1000
started_at = 5
[recent_files]
'/a' = ['x.cpp', 'y.py']
'/gone' = ['z.c']
[expanded_folders]
'/a' = ['src']
[open_files.'/a']
active = 'y.py'
files = [{path = 'x.cpp', case = 2}, {path = 'y.py'}]
[open_files.'']
files = [{path = 't.py'}]
`)
	write(settingsFile, "[terminal]\nmode = 'dropdown'\n")
	write("stdin/0123.toml", "folder = '/a'\n[texts]\n'x.cpp' = \"1 2\\n\"\n")
	write("stdin/4567.toml", "folder = ''\n[texts]\n't.py' = 't'\n")
	write(sessionFile, "[current]\nid_hash = 'abc'\n")

	st, err := NewStore(cfg, stateDir, testLangs)
	if err != nil {
		t.Fatal(err)
	}
	got, err := st.State()
	if err != nil {
		t.Fatal(err)
	}
	if want := (api.Timer{Shown: "timer", StartedAt: 5, Timer: 1000, Length: 60_000}); got.Timer != want {
		t.Fatalf("timer: %+v", got.Timer)
	}
	if got.LastFolder != "/a" || got.StdinHeight != 90 || got.Layout != `{"from":{"explorer_width":280,"terminal_mode":"dropdown"}}` || !slices.Equal(got.RecentFolders, []string{"/a", "/b"}) {
		t.Fatalf("global part: %+v", got)
	}
	if !slices.Equal(got.RecentFiles["/a"], []string{"x.cpp", "y.py"}) || got.RecentFiles["/gone"] != nil ||
		!slices.Equal(got.ExpandedFolders["/a"], []string{"src"}) {
		t.Fatalf("recent files %v, expanded %v", got.RecentFiles, got.ExpandedFolders)
	}
	if a := got.OpenFiles["/a"]; a.Active != "y.py" || len(a.Files) != 2 || a.Files[0].Case != 2 || len(got.OpenFiles[""].Files) != 1 {
		t.Fatalf("open files: %+v", got.OpenFiles)
	}
	if st.Stdin("/a")["x.cpp"] != "1 2\n" || st.Stdin("")["t.py"] != "t" {
		t.Fatalf("stdin: %v %v", st.Stdin("/a"), st.Stdin(""))
	}
	if sess, err := st.Session(); err != nil || sess.Current == nil || sess.Current.IDHash != "abc" {
		t.Fatalf("session: %+v %v", sess, err)
	}
	// The old files are gone; the new ones are in the state folder.
	for _, old := range []string{stateFile, "stdin", sessionFile} {
		if _, err := os.Stat(filepath.Join(cfg, old)); !os.IsNotExist(err) {
			t.Errorf("%s left in the config folder", old)
		}
	}
	if data, _ := os.ReadFile(filepath.Join(stateDir, stateFile)); !strings.Contains(string(data), "format = 5\n") || strings.Contains(string(data), "recent_files") {
		t.Fatalf("state.toml:\n%s", data)
	}
	// A second start finds nothing to move.
	if _, err := NewStore(cfg, stateDir, testLangs); err != nil {
		t.Fatal(err)
	}
	if again, _ := st.State(); !reflect.DeepEqual(again, got) {
		t.Fatal("changed by a second start")
	}
}

// Before format 5 the layout was fields of its own, and the terminal's place a setting: the
// first start puts them into the layout, once, whatever format it jumps from.
func TestOldLayoutKept(t *testing.T) {
	const fields = `explorer_width = 280
explorer_hidden = true
io_mode = 'console'
[terminal]
open = true
dropdown_height = 60
[[terminal.tabs]]
name = 'server'
[terminal.tabs.root]
session = 'ab'
cwd = '/a'
[board]
open = true
`
	const from = `"from":{"explorer_hidden":true,"explorer_width":280,"io_mode":"console",` +
		`"terminal":{"dropdown_height":60,"open":true,"tabs":[{"name":"server","root":{"cwd":"/a","session":"ab"}}]},"terminal_mode":"dropdown"}`
	for _, c := range []struct{ state, want string }{
		{"format = 2\n" + fields, "{" + from + "}"},
		{"format = 4\nlayout = ''\n" + fields, "{" + from + "}"},
		{"format = 4\nlayout = '{\"v\":1,\"small\":{}}'\n" + fields, "{" + from + `,"small":{},"v":1}`},
		{"format = 4\nlayout = '{\"v\":1}'\n", `{"v":1}`},
		{"format = 5\nlayout = '{\"v\":1}'\n", `{"v":1}`},
	} {
		dir, stateDir := t.TempDir(), t.TempDir()
		path := filepath.Join(stateDir, stateFile)
		for p, text := range map[string]string{path: c.state, filepath.Join(dir, settingsFile): "format = 1\n[terminal]\nmode = 'dropdown'\nfont_size = 20\n"} {
			if err := os.WriteFile(p, []byte(text), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		var saved []byte
		for range 2 {
			st, err := NewStore(dir, stateDir, testLangs)
			if err != nil {
				t.Fatal(err)
			}
			if got, err := st.State(); err != nil || got.Layout != c.want {
				t.Fatalf("%q:\n got %s\nwant %s (%v)", c.state[:12], got.Layout, c.want, err)
			}
			data, _ := os.ReadFile(path)
			if !strings.Contains(string(data), "format = 5\n") || strings.Contains(string(data), "explorer_width =") || saved != nil && string(saved) != string(data) {
				t.Fatalf("saved:\n%s", data)
			}
			saved = data
			// The settings are read as before, and saved without it: it was needed only once.
			settings, err := st.Settings()
			if err != nil || settings.Terminal.FontSize != 20 || settings.Problem != "" {
				t.Fatalf("settings: %+v, %v", settings, err)
			}
			settings.Version = ""
			if _, err := st.SaveSettings(settings); err != nil {
				t.Fatal(err)
			}
		}
	}
}

// A folder's file of format 1 (without panes) is read, and saved again: taken for a newer
// Milli's, it would never change any more.
func TestFolderFormat1(t *testing.T) {
	st := newTestStore(t)
	if err := st.SetLastFolder("/a"); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(st.StateDir(), folderName("/a"))
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	old := "format = 1\nfolder = '/a'\n[open]\nactive = 'x.cpp'\n[[open.files]]\npath = 'x.cpp'\n"
	if err := os.WriteFile(path, []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	got, err := st.State()
	if err != nil || got.OpenFiles["/a"].Active != "x.cpp" {
		t.Fatalf("read: %+v, %v", got.OpenFiles, err)
	}
	open := got.OpenFiles["/a"]
	open.Panes = `{"small":[{"tabs":[{"file":"x.cpp"}]}]}`
	if got, err = patched(st, api.StatePatch{OpenFiles: map[string]api.OpenFiles{"/a": open}}); err != nil || got.OpenFiles["/a"].Panes != open.Panes {
		t.Fatalf("saved: %+v, %v", got.OpenFiles, err)
	}
	if data, _ := os.ReadFile(path); !strings.Contains(string(data), "format = 2\n") {
		t.Fatalf("saved:\n%s", data)
	}
}

// A layout is the page's own text: kept as it is, unless it can't be one.
func TestLayout(t *testing.T) {
	st := newTestStore(t)
	good := `{"v":1,"small":{"tree":{"tabs":["code"]}}}`
	for _, text := range []string{good, "{", `"` + strings.Repeat("x", api.MaxLayoutBytes) + `"`} {
		if got, err := patched(st, api.StatePatch{Layout: &text}); err != nil || got.Layout != good {
			t.Errorf("sent %.20q…: kept %q, %v", text, got.Layout, err)
		}
	}
}

// A folder's change (a tab opened, STDIN typed) writes only that folder's file.
func TestFolderChangeWritesOnlyItsFile(t *testing.T) {
	st := newTestStore(t)
	if err := st.SetLastFolder("/a"); err != nil {
		t.Fatal(err)
	}
	state := filepath.Join(st.StateDir(), stateFile)
	before, _ := os.Stat(state)
	open := map[string]api.OpenFiles{"/a": {Files: []api.OpenFile{{Path: "x.cpp"}}}}
	if err := st.PatchState(api.StatePatch{OpenFiles: open, RecentFiles: map[string][]string{"/a": {"x.cpp"}}}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetStdin(api.SaveStdin{Folder: "/a", Path: "x.cpp", Text: "5"}); err != nil {
		t.Fatal(err)
	}
	if after, _ := os.Stat(state); !after.ModTime().Equal(before.ModTime()) {
		t.Error("state.toml was rewritten for a folder's change")
	}
	if got, _ := st.State(); len(got.OpenFiles["/a"].Files) != 1 || got.RecentFiles["/a"][0] != "x.cpp" {
		t.Fatalf("not kept: %+v", got)
	}
}

// Every StatePatch field but the folders' parts changes state.toml: a new field must be
// added to patchesGlobal, or its change would never be saved.
func TestPatchesGlobalCoversEveryField(t *testing.T) {
	folders := map[string]bool{"RecentFiles": true, "ExpandedFolders": true, "OpenFiles": true}
	typ := reflect.TypeFor[api.StatePatch]()
	for i := range typ.NumField() {
		f := typ.Field(i)
		var p api.StatePatch
		v := reflect.ValueOf(&p).Elem().Field(i)
		switch f.Type.Kind() {
		case reflect.Pointer:
			v.Set(reflect.New(f.Type.Elem()))
		case reflect.Map:
			m := reflect.MakeMap(f.Type)
			m.SetMapIndex(reflect.New(f.Type.Key()).Elem(), reflect.New(f.Type.Elem()).Elem())
			v.Set(m)
		default:
			t.Fatalf("%s: a %s field", f.Name, f.Type.Kind())
		}
		if got := patchesGlobal(p); got == folders[f.Name] {
			t.Errorf("%s: patchesGlobal = %v", f.Name, got)
		}
	}
}
