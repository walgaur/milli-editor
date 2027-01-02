package api_test

import (
	"bytes"
	"cmp"
	"encoding/json"
	"flag"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"

	"milli/internal/api"
	"milli/internal/settings"
)

var update = flag.Bool("update", false, "rewrite web/src/api/types.gen.ts")

var typesFile = filepath.Join("..", "..", "web", "src", "api", "types.gen.ts")

// Constants the page needs too, under its own names.
var constants = []struct {
	name, onPage string
	value        any
}{
	{"Prefix", "API_PREFIX", api.Prefix},
	{"PageHeader", "PAGE_HEADER", api.PageHeader},
	{"MaxTestCases", "MAX_TEST_CASES", api.MaxTestCases},
	{"MaxTestBytes", "MAX_TEST_BYTES", api.MaxTestBytes},
	{"NoFile", "NO_FILE", api.NoFile},
	{"TerminalTaken", "TERMINAL_TAKEN", api.TerminalTaken},
}

// Settings with fixed choices: the page's name for their type, and its values (the
// settings' rules have them, not their Go type).
var choices = []struct {
	field, onPage string
	values        []string
}{
	{"EditorSettings.AutoSave", "AutoSave", settings.Rules.AutoSaves},
	{"EditorSettings.Engine", "EditorEngineId", settings.Rules.Engines},
	{"EditorSettings.Theme", "ThemeName", settings.Rules.Themes},
	{"TerminalSettings.ColorTheme", "TerminalThemeId", settings.Rules.TerminalThemes},
	{"TerminalSettings.CursorStyle", "TerminalCursor", settings.Rules.TerminalCursors},
}

// Fields whose type on the page says more than Go's.
var pageTypes = map[string]string{
	"EditorSettings.ColorThemes": "Partial<Record<EditorEngineId, string>>", // only engines have themes
}

// TestTypesFile keeps the page's types (web/src/api/types.gen.ts) the same as the ones in
// this package. `make rules` rewrites that file.
func TestTypesFile(t *testing.T) {
	want := readPackage(t).typeScript()
	if *update {
		if err := os.WriteFile(typesFile, want, 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	if got, err := os.ReadFile(typesFile); err != nil || !bytes.Equal(got, want) {
		t.Fatalf("%s is out of date with internal/api: run `make rules`", typesFile)
	}
}

// word is one value of a type with fixed values, such as RunStatus.
type word struct{ name, value, doc string }

// source is this package's source.
type source struct {
	t      *testing.T
	files  []*ast.File
	names  []string          // of the files
	words  map[string][]word // by type, in the order written
	named  map[string]bool   // fields found in choices or pageTypes
	consts map[string]string // constant → its doc comment
}

func readPackage(t *testing.T) *source {
	t.Helper()
	p := &source{t: t, words: map[string][]word{}, named: map[string]bool{}, consts: map[string]string{}}
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range files {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(token.NewFileSet(), name, nil, parser.ParseComments)
		if err != nil {
			t.Fatal(err)
		}
		p.files, p.names = append(p.files, f), append(p.names, name)
		for _, spec := range specs[*ast.ValueSpec](f, token.CONST) {
			name := spec.Names[0].Name
			p.consts[name] = comment(spec.Doc, spec.Comment)
			if typ, ok := spec.Type.(*ast.Ident); ok {
				value, err := strconv.Unquote(spec.Values[0].(*ast.BasicLit).Value)
				if err != nil {
					t.Fatalf("%s: %v", name, err)
				}
				p.words[typ.Name] = append(p.words[typ.Name], word{name, value, p.consts[name]})
			}
		}
	}
	return p
}

// specs lists a file's type or constant declarations. One without a comment of its own gets
// its group's (`// X is…` above `type X` is read as the group's).
func specs[S ast.Spec](f *ast.File, tok token.Token) []S {
	var out []S
	for _, decl := range f.Decls {
		gd, ok := decl.(*ast.GenDecl)
		if !ok || gd.Tok != tok {
			continue
		}
		for _, s := range gd.Specs {
			switch s := s.(type) {
			case *ast.TypeSpec:
				s.Doc = cmp.Or(s.Doc, gd.Doc)
			case *ast.ValueSpec:
				if len(gd.Specs) == 1 {
					s.Doc = cmp.Or(s.Doc, gd.Doc)
				}
			}
			out = append(out, s.(S))
		}
	}
	return out
}

// comment is the comment above something, or else the one at the end of its line.
func comment(above, beside *ast.CommentGroup) string {
	return strings.TrimSpace(cmp.Or(above.Text(), beside.Text()))
}

func (p *source) typeScript() []byte {
	var b bytes.Buffer
	b.WriteString(`// Generated from the server's types (internal/api) by ` + "`make rules`" + `. Don't edit it: change
// those and run ` + "`make rules`" + ` again (a Go test fails while this file is out of date). Import
// from types.ts, which adds what only the page has.
`)
	for _, c := range constants {
		doc, ok := p.consts[c.name]
		if !ok {
			p.t.Fatalf("no constant api.%s", c.name)
		}
		fmt.Fprintf(&b, "\n%sexport const %s = %s;\n", jsDoc(doc, ""), c.onPage, js(c.value))
	}
	b.WriteString("\n/** The error codes by name (the page's own are in types.ts). */\nexport const SERVER_ERRORS = {\n")
	for _, w := range p.words["ErrorCode"] {
		fmt.Fprintf(&b, "%s  %s: %s,\n", jsDoc(w.doc, "  "), strings.TrimPrefix(w.name, "Code"), js(w.value))
	}
	b.WriteString("} as const;\n\n// Choices of settings (internal/settings/rules.go)\n")
	for _, c := range choices {
		fmt.Fprintf(&b, "\nexport type %s = %s;\n", c.onPage, union(c.values))
	}
	for i, f := range p.files {
		types := specs[*ast.TypeSpec](f, token.TYPE)
		if len(types) > 0 {
			fmt.Fprintf(&b, "\n// %s\n", p.names[i])
		}
		for _, spec := range types {
			b.WriteString("\n" + jsDoc(spec.Doc.Text(), ""))
			if st, ok := spec.Type.(*ast.StructType); ok {
				p.writeStruct(&b, spec.Name.Name, st)
				continue
			}
			words := p.words[spec.Name.Name]
			if len(words) == 0 {
				p.t.Fatalf("api.%s is neither a struct nor a set of words: the page's type for it isn't known", spec.Name.Name)
			}
			var values []string
			for _, w := range words {
				values = append(values, w.value)
			}
			fmt.Fprintf(&b, "export type %s = %s;\n", spec.Name.Name, union(values))
		}
	}
	if len(p.named) != len(choices)+len(pageTypes) {
		p.t.Fatalf("choices or pageTypes name a field that isn't there: found only %v", p.named)
	}
	return b.Bytes()
}

func (p *source) writeStruct(b *bytes.Buffer, name string, st *ast.StructType) {
	var fields bytes.Buffer
	var extends []string
	for _, f := range st.Fields.List {
		if len(f.Names) == 0 { // embedded: its fields are this one's
			extends = append(extends, p.tsType(f.Type, name))
			continue
		}
		where := name + "." + f.Names[0].Name
		if f.Tag == nil || len(f.Names) > 1 {
			p.t.Fatalf("api.%s: one field a line, with its JSON name", where)
		}
		json, opts, _ := strings.Cut(reflect.StructTag(strings.Trim(f.Tag.Value, "`")).Get("json"), ",")
		typ, colon := f.Type, ": "
		ptr, isPtr := typ.(*ast.StarExpr)
		switch opts {
		case "":
		case "omitempty":
			colon = "?: "
			if isPtr {
				typ = ptr.X // left out, not null
			}
		default:
			p.t.Fatalf("api.%s: the page's type isn't known for the JSON option %q", where, opts)
		}
		fmt.Fprintf(&fields, "%s  %s%s%s;\n", jsDoc(comment(f.Doc, f.Comment), "  "), json, colon, p.tsType(typ, where))
	}
	fmt.Fprintf(b, "export interface %s ", name)
	if len(extends) > 0 {
		fmt.Fprintf(b, "extends %s ", strings.Join(extends, ", "))
	}
	fmt.Fprintf(b, "{\n%s}\n", fields.Bytes())
}

// tsType is a field's type on the page. Lists and maps are never null (see doc.go).
func (p *source) tsType(e ast.Expr, where string) string {
	if ts, ok := pageTypes[where]; ok {
		p.named[where] = true
		return ts
	}
	for _, c := range choices {
		if c.field == where {
			p.named[where] = true
			return c.onPage
		}
	}
	switch e := e.(type) {
	case *ast.Ident:
		switch e.Name {
		case "string":
			return "string"
		case "bool":
			return "boolean"
		case "int", "int64", "uint64", "float64":
			return "number"
		}
		if ast.IsExported(e.Name) {
			return e.Name
		}
	case *ast.SelectorExpr:
		if e.Sel.Name == "Time" {
			return "string" // in ISO form
		}
	case *ast.StarExpr:
		return p.tsType(e.X, where) + " | null"
	case *ast.ArrayType:
		return p.tsType(e.Elt, where) + "[]"
	case *ast.MapType:
		return "Record<string, " + p.tsType(e.Value, where) + ">"
	}
	p.t.Fatalf("api.%s: no TypeScript type for %T", where, e)
	return ""
}

func js(v any) string {
	if s, ok := v.(string); ok {
		return "'" + s + "'"
	}
	b, _ := json.Marshal(v)
	return string(b)
}

// union writes words as a TypeScript union ('light' | 'dark').
func union(values []string) string {
	quoted := slices.Clone(values)
	for i, v := range quoted {
		quoted[i] = js(v)
	}
	return strings.Join(quoted, " | ")
}

// jsDoc writes a doc comment as a JSDoc comment ("" for none).
func jsDoc(doc, indent string) string {
	doc = strings.ReplaceAll(strings.TrimSpace(doc), "*/", `*\/`)
	if doc == "" {
		return ""
	}
	lines := strings.Split(doc, "\n")
	if len(lines) == 1 {
		return indent + "/** " + doc + " */\n"
	}
	var b strings.Builder
	b.WriteString(indent + "/**\n")
	for _, l := range lines {
		b.WriteString(strings.TrimRight(indent+" * "+l, " ") + "\n")
	}
	b.WriteString(indent + " */\n")
	return b.String()
}
