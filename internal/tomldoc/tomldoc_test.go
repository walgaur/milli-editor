package tomldoc

import (
	"reflect"
	"slices"
	"strings"
	"testing"
)

type inner struct {
	Size  int    `toml:"size"`
	Name  string `toml:"name"`
	Skip  string `toml:"-"`
	Flags string `toml:"flags"`
}

type doc struct {
	Top   string           `toml:"top"`
	Inner inner            `toml:"inner"`
	Langs map[string]inner `toml:"langs"`
	List  []inner          `toml:"list"`
	Tags  map[string]string
}

func defaults() doc {
	return doc{Top: "t", Inner: inner{Size: 14, Name: "n"}, Langs: map[string]inner{"c": {Size: 1, Flags: "-O2"}}}
}

func TestRead(t *testing.T) {
	d := defaults()
	got, err := Read([]byte(`
top = 5
unknown = 1
[inner]
size = 'big'
name = 'kept'
[langs.c]
size = 'x'
name = 'c'
[langs.go]
flags = '-v'
[[list]]
size = 3
`), &d, nil)
	if err != nil {
		t.Fatal(err)
	}
	// Bad values keep their defaults and are named; the rest is read.
	if !slices.Equal(got.Bad, []string{"inner.size", "langs.c.size", "top"}) || got.Format != 1 || got.Newer {
		t.Fatalf("doc = %+v", got)
	}
	want := doc{
		Top:   "t",
		Inner: inner{Size: 14, Name: "kept"},
		Langs: map[string]inner{"c": {Size: 1, Name: "c", Flags: "-O2"}, "go": {Flags: "-v"}},
		List:  []inner{{Size: 3}},
	}
	if !reflect.DeepEqual(d, want) {
		t.Fatalf("read\n%+v\nwant\n%+v", d, want)
	}
	if p := got.Problem("x.toml"); p == "" {
		t.Error("bad values: no problem")
	}
}

func TestFormats(t *testing.T) {
	migrations := []Migration{func(keys map[string]any) { keys["top"] = keys["old_top"] }}
	d := defaults()
	got, err := Read([]byte("old_top = 'moved'\n"), &d, migrations)
	if err != nil || got.Format != 1 || got.Newer || d.Top != "moved" {
		t.Fatalf("format 1 migrated: %+v %v, top %q", got, err, d.Top)
	}
	d = defaults()
	if got, err = Read([]byte("format = 2\nold_top = 'not moved'\n"), &d, migrations); err != nil || got.Newer || d.Top != "t" {
		t.Fatalf("format 2 isn't migrated: %+v %v, top %q", got, err, d.Top)
	}
	d = defaults()
	got, err = Read([]byte("format = 3\ntop = 'read anyway'\n"), &d, migrations)
	if err != nil || !got.Newer || got.Format != 3 || d.Top != "read anyway" || got.Problem("x.toml") == "" {
		t.Fatalf("newer: %+v %v", got, err)
	}
	for _, bad := range []string{"format = 0\n", "format = 'one'\n", "top = \n"} {
		if _, err := Read([]byte(bad), &d, nil); err == nil {
			t.Errorf("%q read without an error", bad)
		}
	}
}

func TestKeys(t *testing.T) {
	want := []string{
		"Tags map[string]string",
		"inner table", "inner.flags string", "inner.name string", "inner.size int",
		"langs map[string]table", "langs.*.flags string", "langs.*.name string", "langs.*.size int",
		"list []table", "list.flags string", "list.name string", "list.size int",
		"top string",
	}
	if got := Keys(reflect.TypeFor[doc]()); !slices.Equal(got, want) {
		t.Fatalf("keys\n%q\nwant\n%q", got, want)
	}
}

func TestCheckKeys(t *testing.T) {
	typ := reflect.TypeFor[doc]()
	kept := KeysFile(1, typ)
	if msg := CheckKeys("x.toml", 1, typ, kept); msg != "" {
		t.Fatalf("same keys: %s", msg)
	}
	type grown struct {
		doc
		Extra int `toml:"extra"`
	}
	if msg := CheckKeys("x.toml", 1, reflect.TypeFor[grown](), kept); !strings.Contains(msg, "bump its format") {
		t.Fatalf("a key added at the same format: %q", msg)
	}
	if msg := CheckKeys("x.toml", 2, reflect.TypeFor[grown](), kept); !strings.Contains(msg, "-update") || strings.Contains(msg, "bump") {
		t.Fatalf("a key added with a new format: %q", msg)
	}
}
