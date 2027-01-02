package fonts

import (
	"bytes"
	"encoding/binary"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unicode/utf16"

	"milli/internal/testenv"
)

// nameRecord is one entry of a synthetic 'name' table.
type nameRecord struct {
	platform, encoding, lang, nameID uint16
	value                            string
}

func encodeName(records []nameRecord) []byte {
	var storage bytes.Buffer
	var recs bytes.Buffer
	for _, r := range records {
		var raw []byte
		if r.platform == 1 {
			raw = []byte(r.value)
		} else {
			for _, u := range utf16.Encode([]rune(r.value)) {
				raw = binary.BigEndian.AppendUint16(raw, u)
			}
		}
		for _, v := range []uint16{r.platform, r.encoding, r.lang, r.nameID, uint16(len(raw)), uint16(storage.Len())} {
			recs.Write(binary.BigEndian.AppendUint16(nil, v))
		}
		storage.Write(raw)
	}
	out := binary.BigEndian.AppendUint16(nil, 0)
	out = binary.BigEndian.AppendUint16(out, uint16(len(records)))
	out = binary.BigEndian.AppendUint16(out, uint16(6+recs.Len()))
	out = append(out, recs.Bytes()...)
	return append(out, storage.Bytes()...)
}

// buildFont assembles a minimal sfnt with the given tables (tag → bytes).
func buildFont(tables map[string][]byte) []byte {
	tags := make([]string, 0, len(tables))
	for t := range tables {
		tags = append(tags, t)
	}
	hdr := binary.BigEndian.AppendUint32(nil, 0x00010000)
	hdr = binary.BigEndian.AppendUint16(hdr, uint16(len(tags)))
	hdr = append(hdr, make([]byte, 6)...)
	offset := len(hdr) + 16*len(tags)
	var dir, body []byte
	for _, t := range tags {
		data := tables[t]
		dir = append(dir, []byte(t)...)
		dir = binary.BigEndian.AppendUint32(dir, 0)
		dir = binary.BigEndian.AppendUint32(dir, uint32(offset+len(body)))
		dir = binary.BigEndian.AppendUint32(dir, uint32(len(data)))
		body = append(body, data...)
	}
	return append(append(hdr, dir...), body...)
}

func postTable(fixed bool) []byte {
	b := make([]byte, 32)
	if fixed {
		binary.BigEndian.PutUint32(b[12:], 1)
	}
	return b
}

func os2Table(panoseFamily, panoseProportion byte) []byte {
	b := make([]byte, 96)
	b[32], b[35] = panoseFamily, panoseProportion
	return b
}

func TestReadFaces(t *testing.T) {
	win := func(id uint16, v string) nameRecord { return nameRecord{3, 1, 0x409, id, v} }
	tests := []struct {
		name      string
		font      []byte
		family    string
		monospace bool
		wantErr   bool
	}{
		{
			name:      "post isFixedPitch",
			font:      buildFont(map[string][]byte{"name": encodeName([]nameRecord{win(1, "Code Mono")}), "post": postTable(true)}),
			family:    "Code Mono",
			monospace: true,
		},
		{
			name:   "proportional",
			font:   buildFont(map[string][]byte{"name": encodeName([]nameRecord{win(1, "Nice Sans")}), "post": postTable(false)}),
			family: "Nice Sans",
		},
		{
			name: "monospace from OS/2 panose",
			font: buildFont(map[string][]byte{
				"name": encodeName([]nameRecord{win(1, "Panose Mono")}), "post": postTable(false), "OS/2": os2Table(2, 9),
			}),
			family:    "Panose Mono",
			monospace: true,
		},
		{
			name:   "typographic family preferred over legacy family",
			font:   buildFont(map[string][]byte{"name": encodeName([]nameRecord{win(1, "Iosevka Light"), win(16, "Iosevka")})}),
			family: "Iosevka",
		},
		{
			name:   "Windows English preferred over Mac and other languages",
			font:   buildFont(map[string][]byte{"name": encodeName([]nameRecord{{1, 0, 0, 1, "MacName"}, {3, 1, 0x407, 1, "German"}, win(1, "English")})}),
			family: "English",
		},
		{
			name:   "Mac-only name",
			font:   buildFont(map[string][]byte{"name": encodeName([]nameRecord{{1, 0, 0, 1, "Old Mac Font"}})}),
			family: "Old Mac Font",
		},
		{name: "not a font", font: []byte("hello, this is a text file pretending"), wantErr: true},
		{name: "truncated", font: []byte{0, 1, 0, 0, 0, 9}, wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			faces, err := readFaces(bytes.NewReader(tt.font))
			if (err != nil) != tt.wantErr {
				t.Fatalf("err = %v, wantErr %v", err, tt.wantErr)
			}
			if tt.wantErr {
				return
			}
			if len(faces) != 1 || faces[0].family != tt.family || faces[0].monospace != tt.monospace {
				t.Fatalf("faces = %+v, want %q mono=%v", faces, tt.family, tt.monospace)
			}
		})
	}
}

func TestReadCollection(t *testing.T) {
	a := buildFont(map[string][]byte{"name": encodeName([]nameRecord{{3, 1, 0x409, 1, "Coll Mono"}}), "post": postTable(true)})
	b := buildFont(map[string][]byte{"name": encodeName([]nameRecord{{3, 1, 0x409, 1, "Coll Sans"}})})
	hdr := []byte("ttcf")
	hdr = binary.BigEndian.AppendUint32(hdr, 0x00010000)
	hdr = binary.BigEndian.AppendUint32(hdr, 2)
	first := len(hdr) + 8
	hdr = binary.BigEndian.AppendUint32(hdr, uint32(first))
	hdr = binary.BigEndian.AppendUint32(hdr, uint32(first+len(a)))
	// Table offsets inside each embedded font are relative to the file start in a real
	// collection; shift them so the synthetic fonts stay valid at their new positions.
	ttc := append(hdr, shift(a, first)...)
	ttc = append(ttc, shift(b, first+len(a))...)
	faces, err := readFaces(bytes.NewReader(ttc))
	if err != nil || len(faces) != 2 || faces[0].family != "Coll Mono" || !faces[0].monospace || faces[1].family != "Coll Sans" {
		t.Fatalf("faces = %+v, err = %v", faces, err)
	}
}

// shift rewrites a synthetic font's table offsets as if it were placed at `by` in a file.
func shift(font []byte, by int) []byte {
	out := bytes.Clone(font)
	n := int(binary.BigEndian.Uint16(out[4:6]))
	for i := range n {
		at := 12 + 16*i + 8
		binary.BigEndian.PutUint32(out[at:], binary.BigEndian.Uint32(out[at:])+uint32(by))
	}
	return out
}

func TestScanDedupesAndSkipsHidden(t *testing.T) {
	dir := t.TempDir()
	write := func(name string, data []byte) {
		if err := os.WriteFile(filepath.Join(dir, name), data, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	rec := func(v string) []byte { return encodeName([]nameRecord{{3, 1, 0x409, 1, v}}) }
	write("A-Regular.ttf", buildFont(map[string][]byte{"name": rec("Alpha Mono")}))
	write("A-Bold.TTF", buildFont(map[string][]byte{"name": rec("Alpha Mono"), "post": postTable(true)}))
	write("hidden.otf", buildFont(map[string][]byte{"name": rec(".SF NS")}))
	write("notes.txt", []byte("not a font"))
	write("broken.ttf", []byte("garbage"))

	got := scan([]string{dir, filepath.Join(dir, "missing")})
	if len(got) != 1 || got[0].Family != "Alpha Mono" || !got[0].Monospace {
		t.Fatalf("scan = %+v", got)
	}
}

// On machines with fontconfig, the monospace families it reports should be found too.
func TestScanMatchesFontconfig(t *testing.T) {
	if _, err := exec.LookPath("fc-list"); err != nil {
		testenv.Need(t, "fontconfig", "fontconfig not installed")
	}
	out, err := exec.Command("fc-list", ":spacing=mono", "family").Output()
	if err != nil {
		testenv.Need(t, "fontconfig", "fc-list failed")
	}
	found := map[string]bool{}
	for _, f := range NewCatalog().List(true) {
		if f.Monospace {
			found[strings.ToLower(f.Family)] = true
		}
	}
	var want, missing []string
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		names := strings.Split(line, ",") // fontconfig lists aliases: "DejaVu Sans Mono,DejaVu Sans Mono Book"
		want = append(want, names[0])
		hit := false
		for _, n := range names {
			if found[strings.ToLower(strings.TrimSpace(n))] {
				hit = true
			}
		}
		if !hit {
			missing = append(missing, names[0])
		}
	}
	if len(want) > 0 && len(missing)*5 > len(want) { // allow a few unusual fonts
		t.Fatalf("monospace families fontconfig knows but the scan missed (%d of %d): %v", len(missing), len(want), missing)
	}
	t.Logf("fontconfig monospace families: %d, missed: %v", len(want), missing)
}

// An old list is answered at once and renewed in the background.
func TestCatalogRenewsInBackground(t *testing.T) {
	dir := t.TempDir()
	now := time.Now()
	c := &Catalog{dirs: []string{dir}, now: func() time.Time { return now }}
	if got := c.List(false); len(got) != 0 {
		t.Fatalf("empty folder: %v", got)
	}
	now = now.Add(cacheTTL + time.Second)
	c.List(false) // stale: a scan starts
	for range 100 {
		c.mu.Lock()
		done := !c.scanning
		c.mu.Unlock()
		if done {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.scanning || !c.scanned.Equal(now) {
		t.Fatal("the background scan didn't finish")
	}
}

// Font folders that are links, or have linked folders in them (dotfiles), count too, and
// links that go in a circle end.
func TestScanFollowsLinks(t *testing.T) {
	rec := func(v string) []byte { return encodeName([]nameRecord{{3, 1, 0x409, 1, v}}) }
	font := func(dir, family string) {
		t.Helper()
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, family+".ttf"), buildFont(map[string][]byte{"name": rec(family)}), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	link := func(to, at string) {
		t.Helper()
		if err := os.Symlink(to, at); err != nil {
			t.Fatal(err)
		}
	}
	tmp := t.TempDir()
	dotfiles, other := filepath.Join(tmp, "dotfiles"), filepath.Join(tmp, "other")
	font(dotfiles, "Alpha")
	font(other, "Beta")
	link(other, filepath.Join(dotfiles, "more"))
	link(dotfiles, filepath.Join(other, "back"))
	link(dotfiles, filepath.Join(tmp, "fonts"))

	got := scan([]string{filepath.Join(tmp, "fonts")})
	if len(got) != 2 || got[0].Family != "Alpha" || got[1].Family != "Beta" {
		t.Fatalf("scan = %+v", got)
	}
}
