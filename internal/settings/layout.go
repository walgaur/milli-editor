package settings

import (
	"encoding/json"

	"github.com/pelletier/go-toml/v2"

	"milli/internal/api"
)

// Before format 5 of state.toml, the layout was a few fields of its own (format 4 had both).
// They go into the layout's text, under "from": the page builds its first layout from them
// (web/src/dock/saved.ts), so an upgrade keeps the sizes, what was shown and the terminals.

// oldLayoutKeys are the fields that go there.
var oldLayoutKeys = []string{
	"explorer_width", "explorer_hidden", "io_panel_width", "io_panel_collapsed", "io_mode", "test_cases", "terminal",
}

// foldLayout moves the older fields of state.toml into its layout.
func foldLayout(keys map[string]any) {
	from := map[string]any{}
	for _, k := range oldLayoutKeys {
		if v, ok := keys[k]; ok {
			from[k] = v
			delete(keys, k)
		}
	}
	delete(keys, "board") // the board starts out hidden
	if len(from) == 0 {
		return
	}
	text, _ := keys["layout"].(string)
	layout := readLayout(text)
	if layout == nil {
		layout = map[string]any{}
	}
	layout["from"] = from
	if data, err := json.Marshal(layout); err == nil {
		keys["layout"] = string(data)
	}
}

// readLayout reads a layout's text (nil when it can't be read, or is empty).
func readLayout(text string) map[string]any {
	var layout map[string]any
	_ = json.Unmarshal([]byte(text), &layout)
	return layout
}

// upgradeLayout saves a state.toml of an older format once as it's read now, with the one part
// of the old layout that was in settings.toml: a migration only sees its own file, and
// settings.toml loses it the next time it's saved.
func (s *Store) upgradeLayout() {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	st := api.State{}
	doc, err := s.readDoc(stateFile, &st)
	if err != nil || doc.Format >= formats[stateFile] {
		return
	}
	st.Layout = s.withTerminalMode(st.Layout)
	_ = s.writeState(cleanState(st), doc) // not saved: read the same way again next time
}

// withTerminalMode notes in an older layout where the terminal opened: settings.toml's
// terminal.mode, "dropdown" or "panel".
func (s *Store) withTerminalMode(text string) string {
	layout := readLayout(text)
	from, ok := layout["from"].(map[string]any)
	data, _, _, err := s.readFile(settingsFile)
	if !ok || err != nil {
		return text
	}
	var old struct {
		Terminal struct {
			Mode string `toml:"mode"`
		} `toml:"terminal"`
	}
	if toml.Unmarshal(data, &old) != nil || old.Terminal.Mode == "" {
		return text
	}
	from["terminal_mode"] = old.Terminal.Mode
	if data, err = json.Marshal(layout); err != nil {
		return text
	}
	return string(data)
}
