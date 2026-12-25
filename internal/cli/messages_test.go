package cli

import "testing"

// A release links the guide as it was for that release; a build from source, mainline.
func TestGuideURL(t *testing.T) {
	for version, ref := range map[string]string{
		"v0.0.8":      "v0.0.8",
		"v0.0.8-rc.1": "v0.0.8-rc.1",
		"dev":         "mainline",
		"":            "mainline",
		"0.0.8":       "mainline",
	} {
		want := "https://github.com/walgaur/milli-editor/blob/" + ref + "/docs/guide.md#remote-access"
		if got := guideURL(version, "remote-access"); got != want {
			t.Errorf("%q: %s", version, got)
		}
	}
}
