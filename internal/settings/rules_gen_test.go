package settings

import (
	"bytes"
	"encoding/json"
	"flag"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

var update = flag.Bool("update", false, "rewrite web/src/state/settingsRules.gen.ts")

// Where the page gets the settings rules.
var rulesFile = filepath.Join("..", "..", "web", "src", "state", "settingsRules.gen.ts")

// Inputs for the page's tests of its copies of checkToolPath and checkFolder: with the
// server's verdicts written next to them, the two can't drift apart unnoticed.
var (
	toolPathExamples = []string{"", "python3.12", "/opt/jdk-25/bin/java", "~/venvs/ml/bin/python", "./python",
		"bin/python", " /usr/bin/python3", "/usr/bin/py\nthon", "py thon"}
	folderExamples = []string{"", "/opt/python", "~/.local/share/uv", "*/uv/*", "uv", "**/x", "*", "/", "~", "~/",
		"/**", "[x", "a/[x/b", "a/[ab]/c", `a\`, "relative/dir"}
)

// TestRulesFile keeps the page's settings rules the same as the ones here. `make rules`
// (go test ./internal/settings -run TestRulesFile -update) rewrites that file.
func TestRulesFile(t *testing.T) {
	want := rulesTS(t)
	if *update {
		if err := os.WriteFile(rulesFile, want, 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	if got, err := os.ReadFile(rulesFile); err != nil || !bytes.Equal(got, want) {
		t.Errorf("%s is out of date with internal/settings/rules.go: run `make rules`", rulesFile)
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
	type field struct {
		Path    string   `json:"path"`
		Kind    ruleKind `json:"kind"`
		Min     *int     `json:"min,omitempty"`
		Max     *int     `json:"max,omitempty"`
		Values  any      `json:"values,omitempty"`
		Pattern string   `json:"pattern,omitempty"`
		Lower   bool     `json:"lower,omitempty"`
	}
	var fields []field
	for _, r := range rules {
		f := field{Path: r.path, Kind: r.kind, Values: r.values, Pattern: r.re, Lower: r.lower}
		if r.kind == kindNumber {
			f.Min, f.Max = &r.limits.Min, &r.limits.Max
		}
		fields = append(fields, f)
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

/** A setting: its path in the document, and what it accepts. */
export interface Field {
  path: string;
  kind: 'number' | 'choice' | 'text' | 'toggle' | 'special';
  /** A number's range. */
  min?: number;
  max?: number;
  /** A choice's values. */
  values?: readonly (string | number)[];
  /** A text's pattern (a regular expression source; use the 'u' flag), and whether it's kept in lower case. */
  pattern?: string;
  lower?: boolean;
}

/** Where each setting is in the document; and those that are numbers, and on/off switches. */
export type SettingPath = ` + pathUnion(func(rule) bool { return true }) + `;
export type NumberPath = ` + pathUnion(func(r rule) bool { return r.kind == kindNumber }) + `;
export type TogglePath = ` + pathUnion(func(r rule) bool { return r.kind == kindToggle }) + `;

/** Every setting, in the order of the server's rules (a Go test checks none is missing). */
export const FIELDS: readonly Field[] = ` + js(fields) + `;

/** Settings documents with what the server makes of them (Normalize), for testing the page's normalizing. */
export const NORMALIZE_EXAMPLES: { input: unknown; output: Settings }[] = ` + js(normalizeExamples(t)) + `;
`)
	return b.Bytes()
}

// normalizeExamples are settings documents with something wrong in every kind of setting,
// each with what Normalize makes of it: the page must make the same.
func normalizeExamples(t *testing.T) []map[string]any {
	t.Helper()
	var out []map[string]any
	for _, breakIt := range brokenSettings {
		s := Defaults(nil)
		breakIt(&s)
		out = append(out, map[string]any{"input": s, "output": Normalize(s, nil)})
	}
	return out
}

// pathUnion writes the paths of the rules that pass keep as a TypeScript union.
func pathUnion(keep func(rule) bool) string {
	var paths []string
	for _, r := range rules {
		if keep(r) {
			paths = append(paths, "'"+r.path+"'")
		}
	}
	return strings.Join(paths, " | ")
}
