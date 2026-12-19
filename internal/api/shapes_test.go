package api

import (
	"bytes"
	"flag"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
)

var update = flag.Bool("update", false, "rewrite web/src/api/shapes.gen.ts")

// The page's copy of the types here, and the file that checks it.
var (
	pageTypesFile = filepath.Join("..", "..", "web", "src", "api", "types.ts")
	shapesFile    = filepath.Join("..", "..", "web", "src", "api", "shapes.gen.ts")
)

// Request bodies the page builds where it sends them (web/src/api/client.ts), with no type
// of their own in types.ts.
var builtInline = []string{
	"AttachTestCases", "ClaimRequest", "DuplicateRequest", "MakeFolderRequest", "MakeFolderResult",
	"NewTerminalRequest", "PageSystemRequest", "RevealRequest", "SignInRequest", "TakeOverRequest",
}

// TestShapesFile keeps web/src/api/shapes.gen.ts the same as the types here. That file
// lists each type's JSON fields, and the TypeScript compiler checks the page's copy of the
// type (types.ts) has exactly those. `make rules` rewrites it.
func TestShapesFile(t *testing.T) {
	want := shapesTS(t)
	got, err := os.ReadFile(shapesFile)
	if *update {
		if err := os.WriteFile(shapesFile, want, 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	if err != nil || !bytes.Equal(got, want) {
		t.Fatalf("%s is out of date with internal/api: run `make rules`", shapesFile)
	}
}

// held is the type a field holds, through pointers and slices, or as a map's values.
type held struct {
	name  string
	inMap bool
}

// goStruct is a struct type here: its JSON fields, and the struct types of its fields.
type goStruct struct {
	fields []string        // JSON names
	nested map[string]held // JSON name → the type it holds
	embeds []string        // embedded structs, whose fields are its own
}

func shapesTS(t *testing.T) []byte {
	t.Helper()
	structs := apiStructs(t)
	page, err := os.ReadFile(pageTypesFile)
	if err != nil {
		t.Fatal(err)
	}
	onPage := map[string]bool{}
	for _, m := range regexp.MustCompile(`(?m)^export (?:interface|type) (\w+)`).FindAllSubmatch(page, -1) {
		onPage[string(m[1])] = true
	}
	settings, err := os.ReadFile(filepath.Join("..", "..", "web", "src", "api", "settings.gen.ts"))
	if err != nil {
		t.Fatal(err)
	}
	generated := map[string]bool{} // the settings types: made from these, so they can't differ
	for _, m := range regexp.MustCompile(`(?m)^export (?:interface|type) (\w+)`).FindAllSubmatch(settings, -1) {
		onPage[string(m[1])], generated[string(m[1])] = true, true
	}

	// Each type's name on the page: its own, or where a type on the page holds it.
	where := map[string]string{}
	for name := range structs {
		if onPage[name] {
			where[name] = "T." + name
		}
	}
	for changed := true; changed; {
		changed = false
		for _, parent := range slices.Sorted(maps.Keys(structs)) {
			if where[parent] == "" {
				continue
			}
			for _, field := range slices.Sorted(maps.Keys(structs[parent].nested)) {
				h := structs[parent].nested[field]
				if _, isStruct := structs[h.name]; !isStruct || where[h.name] != "" || onPage[h.name] {
					continue
				}
				if h.inMap {
					where[h.name] = fmt.Sprintf("Inner<NonNullable<%s['%s']>[string]>", where[parent], field)
				} else {
					where[h.name] = fmt.Sprintf("Inner<%s['%s']>", where[parent], field)
				}
				changed = true
			}
		}
	}

	var b bytes.Buffer
	b.WriteString(`// Generated from the server's types (internal/api) by ` + "`make rules`" + `. Don't edit it.
// It lists each type's JSON fields, so the TypeScript compiler checks the page's copy of
// it (types.ts): a type error here ("'false' does not satisfy the constraint 'true'") means
// that copy has a field too many or too few. Fix types.ts; after a change in internal/api,
// run ` + "`make rules`" + ` first.
import type * as T from './types';

/** Every key of an object type, and of each member of a union of them. */
type Keys<X> = X extends unknown ? keyof X : never;
/** The object type inside an optional, nullable or list type. */
type Inner<X> = NonNullable<X> extends readonly (infer E)[] ? NonNullable<E> : NonNullable<X>;
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Match<_ extends true> = true;

export type Shapes = [
`)
	for _, name := range slices.Sorted(maps.Keys(structs)) {
		if slices.Contains(builtInline, name) || generated[name] {
			continue
		}
		if where[name] == "" {
			t.Errorf("api.%s isn't on the page: add it to web/src/api/types.ts (or, for a request body the client builds inline, to builtInline in %s)", name, "internal/api/shapes_test.go")
			continue
		}
		var keys []string
		for _, f := range allFields(structs, name) {
			keys = append(keys, "'"+f+"'")
		}
		fmt.Fprintf(&b, "  Match<Same<Keys<%s>, %s>>, // api.%s\n", where[name], strings.Join(keys, " | "), name)
	}
	b.WriteString("];\n")
	return b.Bytes()
}

// allFields lists a struct's JSON fields, its embedded structs' included, sorted.
func allFields(structs map[string]goStruct, name string) []string {
	s := structs[name]
	out := slices.Clone(s.fields)
	for _, e := range s.embeds {
		out = append(out, allFields(structs, e)...)
	}
	slices.Sort(out)
	return out
}

// apiStructs reads the struct types declared in this package.
func apiStructs(t *testing.T) map[string]goStruct {
	t.Helper()
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	structs := map[string]goStruct{}
	for _, file := range files {
		if strings.HasSuffix(file, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(token.NewFileSet(), file, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		ast.Inspect(f, func(n ast.Node) bool {
			ts, ok := n.(*ast.TypeSpec)
			if !ok {
				return true
			}
			st, ok := ts.Type.(*ast.StructType)
			if !ok {
				return false
			}
			s := goStruct{nested: map[string]held{}}
			for _, field := range st.Fields.List {
				if len(field.Names) == 0 {
					s.embeds = append(s.embeds, typeOf(field.Type).name)
					continue
				}
				name := field.Names[0].Name
				if field.Tag != nil {
					tag := strings.Trim(field.Tag.Value, "`")
					if m := regexp.MustCompile(`json:"([^",]*)`).FindStringSubmatch(tag); m != nil {
						name = m[1]
					}
				}
				if name == "-" || !field.Names[0].IsExported() {
					continue
				}
				s.fields = append(s.fields, name)
				if h := typeOf(field.Type); h.name != "" {
					s.nested[name] = h
				}
			}
			structs[ts.Name.Name] = s
			return false
		})
	}
	return structs
}

// typeOf is the named type a field holds, through pointers and slices, or as a map's
// values (no name for anything else, such as a type from another package).
func typeOf(e ast.Expr) held {
	switch e := e.(type) {
	case *ast.Ident:
		return held{name: e.Name}
	case *ast.StarExpr:
		return typeOf(e.X)
	case *ast.ArrayType:
		return typeOf(e.Elt)
	case *ast.MapType:
		return held{name: typeOf(e.Value).name, inMap: true}
	}
	return held{}
}
