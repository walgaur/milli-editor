package settings

import (
	"bytes"
	"encoding/json"
	"flag"
	"os"
	"path/filepath"
	"testing"
)

var update = flag.Bool("update", false, "rewrite web/src/state/settingsRules.gen.ts")

// rulesFile is where the page gets the settings rules.
var rulesFile = filepath.Join("..", "..", "web", "src", "state", "settingsRules.gen.ts")

// Inputs for the page's tests of its copies of checkToolPath and checkFolder: with the
// server's verdicts written next to them, the two can't drift apart unnoticed.
var (
	toolPathExamples = []string{"", "python3.12", "/opt/jdk-25/bin/java", "~/venvs/ml/bin/python", "./python",
		"bin/python", " /usr/bin/python3", "/usr/bin/py\nthon", "py thon"}
	folderExamples = []string{"", "/opt/python", "~/.local/share/uv", "*/uv/*", "uv", "**/x", "*", "/", "~", "~/",
		"/**", "[x", "a/[x/b", "a/[ab]/c", `a\`, "relative/dir"}
)

// TestRulesFile keeps web/src/state/settingsRules.gen.ts the same as the rules here.
// `make rules` (go test ./internal/settings -run TestRulesFile -update) rewrites it.
func TestRulesFile(t *testing.T) {
	want := rulesTS(t)
	got, err := os.ReadFile(rulesFile)
	if *update {
		if err := os.WriteFile(rulesFile, want, 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	if err != nil || !bytes.Equal(got, want) {
		t.Fatalf("%s is out of date with internal/settings/rules.go: run `make rules`", rulesFile)
	}
}

func rulesTS(t *testing.T) []byte {
	t.Helper()
	js := func(v any) string {
		var b bytes.Buffer
		enc := json.NewEncoder(&b)
		enc.SetEscapeHTML(false)
		enc.SetIndent("", "  ")
		if err := enc.Encode(v); err != nil {
			t.Fatal(err)
		}
		return string(bytes.TrimSpace(b.Bytes()))
	}
	type example struct {
		Input string `json:"input"`
		OK    bool   `json:"ok"`
	}
	var tool, folder []example
	for _, p := range toolPathExamples {
		tool = append(tool, example{p, checkToolPath(p) == nil})
	}
	for _, p := range folderExamples {
		folder = append(folder, example{p, checkFolder(p) == nil})
	}
	var b bytes.Buffer
	b.WriteString(`// Generated from the server's settings rules (internal/settings/rules.go) by ` + "`make rules`" + `.
// Don't edit it: change rules.go and run ` + "`make rules`" + ` again (a Go test fails while this
// file is out of date).
import type { Settings } from '../api/types';

/** What each setting accepts. Patterns are regular expression sources (use the 'u' flag). */
export const RULES = ` + js(Rules) + `;

/** The default settings. Each language's default flags come from the server. */
export const DEFAULT_SETTINGS: Settings = ` + js(Defaults(nil)) + `;

/** Inputs with the server's verdicts, for testing the page's copies of the path checks. */
export const PATH_CHECKS = ` + js(map[string][]example{"toolPath": tool, "folder": folder}) + `;
`)
	return b.Bytes()
}
