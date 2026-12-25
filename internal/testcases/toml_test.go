package testcases

import (
	"flag"
	"math/rand/v2"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"milli/internal/api"
	"milli/internal/tomldoc"
)

func TestTOMLLayout(t *testing.T) {
	noted := tc("x", "3\nbob 50\n", "bob 50\n")
	noted.Note = "ties keep\nthe input order"
	got := string(encodeTOML([]api.TestCase{
		noted,
		tc("y", "5", ""),
		tc("z", "", "it's\r\n"),
		{ID: "n", Note: "only a note"},
	}))
	want := `format = 1

[[case]]
note = '''
ties keep
the input order'''
input = '''
3
bob 50
'''
expected = '''
bob 50
'''

[[case]]
input = '5'

[[case]]
expected = """
it's\r
"""

[[case]]
note = 'only a note'
`
	if got != want {
		t.Fatalf("got:\n%s\nwant:\n%s", got, want)
	}
}

// Whatever a case holds comes back byte for byte.
func TestTOMLRoundTrip(t *testing.T) {
	texts := []string{
		"", "x", "\n", "\n\n", "a\n", "\na", "it's", "it's\n", "end'", "end'\n'", "'''", "a'''b\n",
		`"""`, `a\b`, "a\\\n", "tab\there", "cr\r\nlf", "\r", "nul\x00", "bell\a\v\f\b", "del\x7f",
		"ünï ☃ 𝄞\n", "\"quoted\"\n", "line\\\nnext", "''", "'\n'", "x\"\"\"y\n",
	}
	r := rand.New(rand.NewPCG(1, 2))
	pieces := []string{"a", "'", "\"", "\\", "\n", "\r", "\t", "\x01", "ü", " ", "'''", `"""`}
	for range 300 {
		var b strings.Builder
		for range r.IntN(12) {
			b.WriteString(pieces[r.IntN(len(pieces))])
		}
		texts = append(texts, b.String())
	}
	for _, in := range texts {
		for _, exp := range []string{"", in, "out\n"} {
			cases := []api.TestCase{tc("1", in, exp), tc("2", exp, in)}
			cases[0].Note, cases[1].Note = exp, in
			got, err := decodeTOML(encodeTOML(cases))
			if err != nil {
				t.Fatalf("%q / %q: %v\n%s", in, exp, err, encodeTOML(cases))
			}
			if len(got) != 2 || got[0].Input != in || got[0].Expected != exp || got[1].Input != exp || got[1].Expected != in ||
				got[0].Note != exp || got[1].Note != in {
				t.Fatalf("%q / %q came back as %+v\n%s", in, exp, got, encodeTOML(cases))
			}
		}
	}
}

func TestTOMLErrors(t *testing.T) {
	for name, file := range map[string]string{
		"a typo":          "[[case]]\ninput = 'x\n",
		"merge conflict":  "[[case]]\n<<<<<<< HEAD\ninput = 'a'\n=======\ninput = 'b'\n>>>>>>> main\n",
		"too many cases":  strings.Repeat("[[case]]\ninput = 'x'\n", api.MaxTestCases+1),
		"not a case list": "case = 'x'\n",
		"a newer format":  "format = 2\n[[case]]\ninput = 'x'\n",
		"format zero":     "format = 0\n",
	} {
		if _, err := decodeTOML([]byte(file)); err == nil {
			t.Errorf("%s: read without an error", name)
		}
	}
	// Ids are given by position; a key Milli doesn't know is ignored.
	got, err := decodeTOML([]byte("[[case]]\ninput = 'a'\nname = 'first'\n\n[[case]]\n"))
	if err != nil || len(got) != 2 || got[0].ID != "1" || got[1].ID != "2" || got[1].Input != "" {
		t.Fatalf("got %+v, %v", got, err)
	}
	// A case over the size limit (written by hand, or before it) is still read.
	big := strings.Repeat("x", api.MaxTestBytes+1)
	if got, err = decodeTOML([]byte("[[case]]\ninput = '" + big + "'\n")); err != nil || got[0].Input != big {
		t.Fatalf("a large case: %v", err)
	}
}

// The file's keys are kept for its format: adding, renaming or retyping one without bumping
// fileFormat fails here (an older Milli would drop the new keys from the repo).
func TestFormatKeys(t *testing.T) {
	path := filepath.Join("testdata", "tests.keys")
	typ := reflect.TypeFor[tomlFile]()
	if *update {
		if err := os.WriteFile(path, []byte(tomldoc.KeysFile(fileFormat, typ)), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	kept, _ := os.ReadFile(path)
	if msg := tomldoc.CheckKeys(".milli/tests/*.toml", fileFormat, typ, string(kept)); msg != "" {
		t.Error(msg)
	}
	// Format 1 without the line (written before format numbers) reads as format 1.
	if got, err := decodeTOML([]byte("[[case]]\ninput = 'a'\n")); err != nil || len(got) != 1 {
		t.Fatalf("no format line: %v", err)
	}
}

var update = flag.Bool("update", false, "rewrite testdata/tests.keys")
