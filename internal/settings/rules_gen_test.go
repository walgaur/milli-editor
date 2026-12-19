package settings

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"milli/internal/api"
)

var update = flag.Bool("update", false, "rewrite the page's generated settings files")

// Where the page gets the settings rules, and the settings types.
var (
	rulesFile = filepath.Join("..", "..", "web", "src", "state", "settingsRules.gen.ts")
	typesFile = filepath.Join("..", "..", "web", "src", "api", "settings.gen.ts")
)

// Inputs for the page's tests of its copies of checkToolPath and checkFolder: with the
// server's verdicts written next to them, the two can't drift apart unnoticed.
var (
	toolPathExamples = []string{"", "python3.12", "/opt/jdk-25/bin/java", "~/venvs/ml/bin/python", "./python",
		"bin/python", " /usr/bin/python3", "/usr/bin/py\nthon", "py thon"}
	folderExamples = []string{"", "/opt/python", "~/.local/share/uv", "*/uv/*", "uv", "**/x", "*", "/", "~", "~/",
		"/**", "[x", "a/[x/b", "a/[ab]/c", `a\`, "relative/dir"}
)

// TestRulesFile keeps the page's generated settings files the same as the rules here and
// the settings types in internal/api/settings.go. `make rules` (go test ./internal/settings
// -run TestRulesFile -update) rewrites them.
func TestRulesFile(t *testing.T) {
	for file, want := range map[string][]byte{rulesFile: rulesTS(t), typesFile: settingsTypesTS(t)} {
		got, err := os.ReadFile(file)
		if *update {
			if err := os.WriteFile(file, want, 0o644); err != nil {
				t.Fatal(err)
			}
			continue
		}
		if err != nil || !bytes.Equal(got, want) {
			t.Errorf("%s is out of date with internal/settings/rules.go or internal/api/settings.go: run `make rules`", file)
		}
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

// Names on the page for the choices of some settings (the others are written out where used).
var choiceTypeNames = map[string]string{
	"editor.theme":         "ThemeName",
	"editor.engine":        "EditorEngineId",
	"editor.autoSave":      "AutoSave",
	"terminal.mode":        "TerminalMode",
	"terminal.colorTheme":  "TerminalThemeId",
	"terminal.cursorStyle": "TerminalCursor",
}

// Settings whose type on the page says more than Go's.
var pageTypes = map[string]string{
	"editor.colorThemes": "Partial<Record<EditorEngineId, ThemePair>>", // only engines have themes
}

// settingsTypesTS writes api.Settings and the types in it as TypeScript, with Go's doc
// comments, and each choice as the union of its values.
func settingsTypesTS(t *testing.T) []byte {
	t.Helper()
	docs := goDocs(t, filepath.Join("..", "api", "settings.go"))
	rulesByPath := map[string]rule{}
	for _, r := range rules {
		rulesByPath[r.path] = r
	}
	var b bytes.Buffer
	b.WriteString(`// Generated from the server's settings types (internal/api/settings.go) and rules
// (internal/settings/rules.go) by ` + "`make rules`" + `. Don't edit it: change those and run
// ` + "`make rules`" + ` again (a Go test fails while this file is out of date).
`)
	for _, path := range slices.Sorted(maps.Keys(choiceTypeNames)) {
		fmt.Fprintf(&b, "\nexport type %s = %s;\n", choiceTypeNames[path], union(rulesByPath[path].values))
	}
	var write func(t reflect.Type, prefix string)
	written := map[string]bool{}
	write = func(typ reflect.Type, prefix string) {
		if written[typ.Name()] {
			return
		}
		written[typ.Name()] = true
		var nested []func()
		b.WriteString("\n" + jsDoc(docs[typ.Name()], ""))
		fmt.Fprintf(&b, "export interface %s {\n", typ.Name())
		for f := range typ.Fields() {
			name, opts, _ := strings.Cut(f.Tag.Get("json"), ",")
			if name == "-" {
				continue // not sent to the page
			}
			path := prefix + name
			b.WriteString(jsDoc(docs[typ.Name()+"."+f.Name], "  "))
			optional := ""
			if strings.Contains(opts, "omitempty") {
				optional = "?"
			}
			fmt.Fprintf(&b, "  %s%s: %s;\n", name, optional, tsType(f.Type, path, rulesByPath))
			ft := f.Type
			if ft.Kind() == reflect.Map {
				ft = ft.Elem()
			}
			if ft.Kind() == reflect.Struct {
				nested = append(nested, func() { write(ft, path+".") })
			}
		}
		b.WriteString("}\n")
		for _, n := range nested {
			n()
		}
	}
	write(reflect.TypeFor[api.Settings](), "")
	return b.Bytes()
}

func tsType(typ reflect.Type, path string, rulesByPath map[string]rule) string {
	if ts, ok := pageTypes[path]; ok {
		return ts
	}
	if name, ok := choiceTypeNames[path]; ok {
		return name
	}
	switch typ.Kind() {
	case reflect.Bool:
		return "boolean"
	case reflect.Int:
		return "number"
	case reflect.String:
		if r, ok := rulesByPath[path]; ok && r.kind == kindChoice {
			return union(r.values)
		}
		return "string"
	case reflect.Slice:
		return tsType(typ.Elem(), "", nil) + "[]"
	case reflect.Map:
		return "Record<string, " + tsType(typ.Elem(), "", nil) + ">"
	case reflect.Struct:
		return typ.Name()
	}
	panic("no TypeScript type for " + typ.String())
}

// union writes a choice's values as a TypeScript union ('light' | 'dark').
func union(values any) string {
	var parts []string
	for _, v := range values.([]string) {
		parts = append(parts, "'"+v+"'")
	}
	return strings.Join(parts, " | ")
}

// goDocs reads the doc comments of a Go file's types ("Settings") and their fields
// ("Settings.Editor"): a field's comment above it, or else at the end of its line.
func goDocs(t *testing.T, file string) map[string]string {
	t.Helper()
	f, err := parser.ParseFile(token.NewFileSet(), file, nil, parser.ParseComments)
	if err != nil {
		t.Fatal(err)
	}
	docs := map[string]string{}
	for _, decl := range f.Decls {
		gd, ok := decl.(*ast.GenDecl)
		if !ok {
			continue
		}
		for _, spec := range gd.Specs {
			ts, ok := spec.(*ast.TypeSpec)
			if !ok {
				continue
			}
			docs[ts.Name.Name] = gd.Doc.Text()
			st, ok := ts.Type.(*ast.StructType)
			if !ok {
				continue
			}
			for _, field := range st.Fields.List {
				doc := field.Doc.Text()
				if doc == "" {
					doc = field.Comment.Text()
				}
				for _, n := range field.Names {
					docs[ts.Name.Name+"."+n.Name] = doc
				}
			}
		}
	}
	return docs
}

// jsDoc writes a doc comment as a JSDoc comment ("" for none).
func jsDoc(doc, indent string) string {
	doc = strings.TrimSpace(doc)
	if doc == "" {
		return ""
	}
	lines := strings.Split(doc, "\n")
	if len(lines) == 1 {
		return indent + "/** " + lines[0] + " */\n"
	}
	var b strings.Builder
	b.WriteString(indent + "/**\n")
	for _, l := range lines {
		b.WriteString(strings.TrimRight(indent+" * "+l, " ") + "\n")
	}
	b.WriteString(indent + " */\n")
	return b.String()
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
