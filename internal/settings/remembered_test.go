package settings

import (
	"reflect"
	"testing"

	"milli/internal/api"
)

// Every field a page can ask to remember is kept, when it's sent by itself and read by a
// Milli started later. A field is named in several places (StatePatch, PatchState,
// patchesGlobal, State); one forgotten there is lost without a word.
func TestEveryStateFieldIsKept(t *testing.T) {
	yes, width, console, layout := true, 321, "console", `{"v":1}`
	samples := api.StatePatch{
		LanguageOverrides: map[string]string{"/a/x.txt": "cpp"},
		RecentFiles:       map[string][]string{"/a": {"x.c"}},
		ExpandedFolders:   map[string][]string{"/a": {"src"}},
		OpenFiles:         map[string]api.OpenFiles{"/a": {Files: []api.OpenFile{{Path: "x.c", Case: 2}}, Active: "x.c", Panes: `{"small":[]}`}},
		Layout:            &layout,
		ExplorerWidth:     &width,
		ExplorerHidden:    &yes,
		IOPanelWidth:      &width,
		StdinHeight:       &width,
		IOPanelCollapsed:  &yes,
		StdinCollapsed:    &yes,
		OutputCollapsed:   &yes,
		IOMode:            &console,
		TestCases:         &yes,
		CasesAllShown:     &yes,
		CaseHeights:       &api.CaseHeights{Note: 50, Input: 60, Expected: 70},
		CasePanel:         &api.CasePanel{CardHeight: 80, CardFolded: true, ResultFolded: true},
		Timer:             &api.Timer{Shown: "timer", StartedAt: 5, Stopwatch: 1000, Timer: 2000, Length: 60_000},
		Terminal: &api.TerminalLayout{Open: true, Maximized: true, DropdownHeight: 60, PanelHeight: 300,
			Tabs: []api.TerminalTab{{Name: "mine", Root: api.TerminalPane{Session: "s1", Cwd: "/a"}, Focused: "s1"}}},
		Board: &api.BoardLayout{Open: true},
	}
	// Set by opening a folder, not by a patch.
	byOpening := map[string]bool{"LastFolder": true, "RecentFolders": true}

	all := reflect.ValueOf(samples)
	for i := range all.NumField() {
		name, sample := all.Type().Field(i).Name, all.Field(i)
		t.Run(name, func(t *testing.T) {
			if sample.IsZero() {
				t.Fatalf("StatePatch.%s has no sample in this test: add one", name)
			}
			st := newTestStore(t)
			if err := st.SetLastFolder("/a"); err != nil {
				t.Fatal(err)
			}
			var patch api.StatePatch
			reflect.ValueOf(&patch).Elem().Field(i).Set(sample)
			if err := st.PatchState(patch); err != nil {
				t.Fatal(err)
			}
			later, err := NewStore(st.Dir(), st.StateDir(), testLangs)
			if err != nil {
				t.Fatal(err)
			}
			state, err := later.State()
			if err != nil {
				t.Fatal(err)
			}
			got := reflect.ValueOf(state).FieldByName(name)
			if !got.IsValid() {
				t.Fatalf("State has no %s", name)
			}
			want := reflect.Indirect(sample)
			if !reflect.DeepEqual(got.Interface(), want.Interface()) {
				t.Errorf("sent %+v, kept %+v", want, got)
			}
		})
	}
	state := reflect.TypeFor[api.State]()
	for i := range state.NumField() {
		name := state.Field(i).Name
		if _, ok := all.Type().FieldByName(name); !ok && !byOpening[name] {
			t.Errorf("State.%s can't be sent by a page: add it to StatePatch", name)
		}
	}
}
