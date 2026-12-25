package settings

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"milli/internal/api"
	"milli/internal/tomldoc"
)

// Each file's keys are kept for its format: adding, renaming or retyping a key without
// bumping the format fails here (an older Milli would save over the new keys).
func TestFormatKeys(t *testing.T) {
	for name, typ := range map[string]reflect.Type{settingsFile: reflect.TypeFor[api.Settings](), stateFile: reflect.TypeFor[api.State]()} {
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
	if data, _ := os.ReadFile(path); !strings.Contains(string(data), "\n\nformat = 1\n\n[") {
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
	path := filepath.Join(st.Dir(), stateFile)
	put := func(text string) {
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	// A bad value is left at its default; the next save puts it right.
	put("explorer_width = 'wide'\nio_panel_width = 400\n")
	got, err := st.State()
	if err != nil || got.ExplorerWidth != 0 || got.IOPanelWidth != 400 {
		t.Fatalf("bad value: %d %d, %v", got.ExplorerWidth, got.IOPanelWidth, err)
	}
	w := 250
	if _, err := st.PatchState(api.StatePatch{ExplorerWidth: &w}); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(path); !strings.Contains(string(data), "format = 1\n") || !strings.Contains(string(data), "explorer_width = 250") {
		t.Fatalf("saved:\n%s", data)
	}

	// Written by a newer Milli: read, never saved over.
	newer := "format = 2\nexplorer_width = 300\nsomething_new = 'kept'\n"
	put(newer)
	if got, err = st.State(); err != nil || got.ExplorerWidth != 300 {
		t.Fatalf("newer: %d, %v", got.ExplorerWidth, err)
	}
	if _, err := st.PatchState(api.StatePatch{ExplorerWidth: &w}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetLastFolder("/a"); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(path); string(data) != newer {
		t.Fatalf("a newer state.toml was saved over:\n%s", data)
	}
}
