package testcases

import (
	"bytes"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/pelletier/go-toml/v2"

	"milli/internal/api"
	"milli/internal/tomldoc"
)

// The test case files in a folder (.milli/tests/<file>.toml) are TOML, written so they read
// well in a diff:
//
//	format = 1
//
//	[[case]]
//	note = 'ties keep the input order'
//	input = '''
//	3
//	bob 50
//	'''
//	expected = '''
//	bob 50
//	'''
//
// A case's text is kept byte for byte. Text TOML can't hold as written (a "'''", a
// carriage return, other control characters) is written as an escaped "…" string instead.
// An empty note, input or expected output is left out.

// fileFormat is the format of the test case files this Milli writes (tomldoc). Bump it for
// any key added, renamed or changed in type (TestFormatKeys says so): the files go into
// git, and an older Milli then leaves a newer file alone instead of dropping its new keys.
const fileFormat = 1

type tomlFile struct {
	Format int        `toml:"format"`
	Case   []tomlCase `toml:"case"`
}

type tomlCase struct {
	Note     string `toml:"note"`
	Input    string `toml:"input"`
	Expected string `toml:"expected"`
}

// encodeTOML writes cases in the format above.
func encodeTOML(cases []api.TestCase) []byte {
	var b bytes.Buffer
	b.WriteString(tomldoc.FormatLine(fileFormat))
	for _, c := range cases {
		b.WriteString("\n[[case]]\n")
		writeKey(&b, "note", c.Note)
		writeKey(&b, "input", c.Input)
		writeKey(&b, "expected", c.Expected)
	}
	return b.Bytes()
}

func writeKey(b *bytes.Buffer, key, s string) {
	if s == "" {
		return
	}
	b.WriteString(key)
	b.WriteString(" = ")
	b.WriteString(tomlString(s))
	b.WriteByte('\n')
}

// tomlString returns s as a TOML string: a literal string (in single quotes, three of them
// over several lines) when it can be, so it reads as written, else an escaped one.
func tomlString(s string) string {
	if !utf8.ValidString(s) {
		s = strings.ToValidUTF8(s, "�") // TOML is UTF-8; the API's strings already are
	}
	multiline := strings.Contains(s, "\n")
	// Over several lines, the newline right after the opening quotes isn't part of the text.
	if literalOK(s, multiline) {
		if multiline {
			return "'''\n" + s + "'''"
		}
		return "'" + s + "'"
	}
	if multiline {
		return `"""` + "\n" + escape(s, true) + `"""`
	}
	return `"` + escape(s, false) + `"`
}

// escape writes s for a "…" (or """…""") string: quotes, backslashes and control
// characters escaped; newlines kept as they are over several lines.
func escape(s string, multiline bool) string {
	var b strings.Builder
	for _, r := range s {
		switch {
		case r == '"':
			b.WriteString(`\"`)
		case r == '\\':
			b.WriteString(`\\`)
		case r == '\n' && multiline:
			b.WriteByte('\n')
		case r == '\n':
			b.WriteString(`\n`)
		case r == '\t':
			b.WriteByte('\t')
		case r == '\r':
			b.WriteString(`\r`)
		case r < 0x20 || r == 0x7f:
			fmt.Fprintf(&b, `\u%04X`, r)
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

// literalOK reports whether s can be written as a literal string: no control characters
// but tab (and newline, over several lines), and nothing that would end the string early.
func literalOK(s string, multiline bool) bool {
	for _, r := range s {
		if (r < 0x20 && r != '\t' && !(multiline && r == '\n')) || r == 0x7f {
			return false
		}
	}
	if multiline {
		// ''' ends the string; a ' just before the closing ''' would be read as part of it.
		return !strings.Contains(s, "'''") && !strings.HasSuffix(s, "'")
	}
	return !strings.Contains(s, "'")
}

// errConflictMarkers: the file still has git's merge conflict markers in it.
var errConflictMarkers = errors.New("it has merge conflict markers (<<<<<<<): finish the merge")

// decodeTOML reads a test case file. Its cases get the ids "1", "2", … (ids aren't kept in
// the file; they only tell cases apart while the page shows them).
func decodeTOML(data []byte) ([]api.TestCase, error) {
	if hasConflictMarkers(data) {
		return nil, errConflictMarkers
	}
	f := tomlFile{Format: 1} // a file from before format numbers
	if err := toml.Unmarshal(data, &f); err != nil {
		var de *toml.DecodeError
		if errors.As(err, &de) {
			line, col := de.Position()
			return nil, fmt.Errorf("line %d column %d: %s", line, col, strings.TrimPrefix(de.Error(), "toml: "))
		}
		return nil, errors.New(strings.TrimPrefix(err.Error(), "toml: "))
	}
	switch {
	case f.Format < 1:
		return nil, errors.New("format must be a whole number from 1")
	case f.Format > fileFormat:
		return nil, fmt.Errorf("it was written by a newer Milli (format %d): update Milli to use it", f.Format)
	}
	cases := make([]api.TestCase, len(f.Case))
	for i, c := range f.Case {
		cases[i] = api.TestCase{ID: strconv.Itoa(i + 1), Input: c.Input, Expected: c.Expected, Note: c.Note}
	}
	if err := validateList(cases); err != nil {
		return nil, err
	}
	return cases, nil
}

// hasConflictMarkers reports whether a line starts with git's "<<<<<<< " marker.
func hasConflictMarkers(data []byte) bool {
	for line := range bytes.Lines(data) {
		if bytes.HasPrefix(line, []byte("<<<<<<< ")) {
			return true
		}
	}
	return false
}
