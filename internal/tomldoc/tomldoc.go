// Package tomldoc reads and writes the format of Milli's TOML files (settings.toml,
// state.toml, the test case files): a format number on top, so a Milli that finds a file
// written by a newer one knows not to save over it (its fields would be lost), and a
// reading that is lenient per key, so one bad value doesn't fail the whole file.
//
// The rule for whoever changes a file's fields: any key added, renamed or changed in type
// bumps that file's format (with a migration for renames and type changes). A test keeps
// the keys of each format (see Keys), so a change can't slip in without one.
package tomldoc

import (
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"

	"github.com/pelletier/go-toml/v2"
)

// FormatKey is the key that holds a file's format number.
const FormatKey = "format"

// FormatLine is the line that starts a file of format n.
func FormatLine(n int) string { return fmt.Sprintf("%s = %d\n", FormatKey, n) }

// Doc describes a file just read.
type Doc struct {
	// Format is the file's format number: 1 when it has none (written before there were
	// format numbers).
	Format int
	// Newer: written by a newer Milli (a format this one doesn't know). Its values were
	// read as far as they could be; it must not be saved over.
	Newer bool
	// Bad are the keys whose values couldn't be read ("limits.memory_limit_mb"): those
	// were left at their defaults.
	Bad []string
}

// Problem says why a file can't be saved over now ("" when it can), naming it as name.
func (d Doc) Problem(name string) string {
	switch {
	case d.Newer:
		return fmt.Sprintf("%s was written by a newer Milli (format %d): update Milli to change it here.", name, d.Format)
	case len(d.Bad) > 0:
		return fmt.Sprintf("%s has values Milli can't read (%s), so the defaults are used for them: fix or remove them in the file.", name, strings.Join(d.Bad, ", "))
	}
	return ""
}

// Migration upgrades a file's keys by one format (from format i+1 to i+2 for the i-th of
// a list), before they are read.
type Migration func(keys map[string]any)

// Read parses data over v, a pointer to a struct holding the defaults. A file of an older
// format is upgraded by migrations first (the current format is len(migrations)+1). Each
// key is read on its own: a value of the wrong type leaves its field as it was and is
// listed in Doc.Bad. Keys v doesn't know are ignored. Only a syntax error fails the read.
func Read(data []byte, v any, migrations []Migration) (Doc, error) {
	var keys map[string]any
	if err := toml.Unmarshal(data, &keys); err != nil {
		return Doc{}, err
	}
	doc := Doc{Format: 1}
	if f, ok := keys[FormatKey]; ok {
		n, ok := f.(int64)
		if !ok || n < 1 {
			return Doc{}, errors.New("format must be a whole number from 1")
		}
		doc.Format = int(n)
		delete(keys, FormatKey)
	}
	current := len(migrations) + 1
	doc.Newer = doc.Format > current
	for f := doc.Format; f < current; f++ {
		migrations[f-1](keys)
	}
	decodeStruct(keys, reflect.ValueOf(v).Elem(), "", &doc.Bad)
	slices.Sort(doc.Bad)
	return doc, nil
}

// Name returns a struct field's TOML key ("" when it has none).
func Name(f reflect.StructField) string {
	if !f.IsExported() {
		return ""
	}
	name, _, _ := strings.Cut(f.Tag.Get("toml"), ",")
	if name == "-" {
		return ""
	}
	if name == "" {
		name = f.Name
	}
	return name
}

func join(prefix, key string) string {
	if prefix == "" {
		return key
	}
	return prefix + "." + key
}

// decodeStruct reads keys into the struct v, field by field.
func decodeStruct(keys map[string]any, v reflect.Value, prefix string, bad *[]string) {
	t := v.Type()
	for i := range t.NumField() {
		name := Name(t.Field(i))
		value, ok := keys[name]
		if name == "" || !ok {
			continue
		}
		decodeField(value, v.Field(i), join(prefix, name), bad)
	}
}

// decodeField reads one value into the field v: a table into a struct key by key, a table
// of tables into a map of structs entry by entry (over the entries it already has), and
// anything else whole.
func decodeField(value any, v reflect.Value, key string, bad *[]string) {
	t := v.Type()
	switch {
	case t.Kind() == reflect.Struct:
		table, ok := value.(map[string]any)
		if !ok {
			*bad = append(*bad, key)
			return
		}
		decodeStruct(table, v, key, bad)
	case t.Kind() == reflect.Map && t.Key().Kind() == reflect.String && t.Elem().Kind() == reflect.Struct:
		table, ok := value.(map[string]any)
		if !ok {
			*bad = append(*bad, key)
			return
		}
		if v.IsNil() {
			v.Set(reflect.MakeMap(t))
		}
		for name, entry := range table {
			k := reflect.ValueOf(name).Convert(t.Key())
			elem := reflect.New(t.Elem()).Elem()
			if old := v.MapIndex(k); old.IsValid() {
				elem.Set(old)
			}
			decodeField(entry, elem, join(key, name), bad)
			v.SetMapIndex(k, elem)
		}
	default:
		if !decodeWhole(value, v) {
			*bad = append(*bad, key)
		}
	}
}

// decodeWhole reads a value into v as TOML would, through a one-field document.
func decodeWhole(value any, v reflect.Value) bool {
	data, err := toml.Marshal(map[string]any{"v": value})
	if err != nil {
		return false
	}
	box := reflect.New(reflect.StructOf([]reflect.StructField{{Name: "V", Type: v.Type(), Tag: `toml:"v"`}}))
	if err := toml.Unmarshal(data, box.Interface()); err != nil {
		return false
	}
	v.Set(box.Elem().Field(0))
	return true
}

// Keys lists the keys a struct type is written with, one per line ("editor.font_size";
// a map's keys as "*"), for the test that keeps each format's keys.
func Keys(t reflect.Type) []string {
	var out []string
	inside := map[reflect.Type]bool{} // the structs being walked: a pane holds panes
	var walk func(t reflect.Type, prefix string)
	walk = func(t reflect.Type, prefix string) {
		for t.Kind() == reflect.Pointer || t.Kind() == reflect.Slice {
			t = t.Elem()
		}
		switch t.Kind() {
		case reflect.Struct:
			if inside[t] {
				return
			}
			inside[t] = true
			defer delete(inside, t)
			for i := range t.NumField() {
				if name := Name(t.Field(i)); name != "" {
					out = append(out, join(prefix, name)+" "+typeName(t.Field(i).Type))
					walk(t.Field(i).Type, join(prefix, name))
				}
			}
		case reflect.Map:
			walk(t.Elem(), join(prefix, "*"))
		}
	}
	walk(t, "")
	slices.Sort(out)
	return out
}

// typeName is a field type's shape, so a type change shows in Keys too.
func typeName(t reflect.Type) string {
	switch t.Kind() {
	case reflect.Pointer:
		return "*" + typeName(t.Elem())
	case reflect.Slice:
		return "[]" + typeName(t.Elem())
	case reflect.Map:
		return "map[" + typeName(t.Key()) + "]" + typeName(t.Elem())
	case reflect.Struct:
		return "table"
	}
	return t.Kind().String()
}

// KeysFile is what a format's keys file holds (testdata/<file>.keys): the format number,
// then the keys a struct type is written with. A test compares it with the file kept, so a
// key added, renamed or changed in type fails it until the format is bumped.
func KeysFile(format int, t reflect.Type) string {
	return fmt.Sprintf("format %d\n%s\n", format, strings.Join(Keys(t), "\n"))
}

// CheckKeys compares a format's keys with the file kept (want) and says what to do when
// they differ ("" when they match). wantFormat is the format the kept file was made for.
func CheckKeys(name string, format int, t reflect.Type, kept string) string {
	got := KeysFile(format, t)
	if got == kept {
		return ""
	}
	keptFormat := 0
	_, _ = fmt.Sscanf(kept, "format %d", &keptFormat)
	if keptFormat == format {
		return fmt.Sprintf("the keys of %s changed but its format is still %d: bump its format (with a migration for a renamed key or a changed type), then rerun with -update", name, format)
	}
	return fmt.Sprintf("%s is at format %d now: rerun with -update to keep its keys", name, format)
}
