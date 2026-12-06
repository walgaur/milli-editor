// Package fonts lists the fonts installed on this machine, for the font pickers in
// Settings. It reads the font files in fontconfig's usual folders itself (catalog.go,
// sfnt.go): no fontconfig or other tools needed.
package fonts

import (
	"encoding/binary"
	"errors"
	"io"
	"strings"
	"unicode/utf16"
)

// face is what milli needs from one font face.
type face struct {
	family    string
	monospace bool
}

const (
	maxTables    = 512
	maxNameTable = 1 << 20
	maxFaces     = 64 // faces read from one collection file
)

var errNotFont = errors.New("not a TrueType/OpenType font")

// readFaces reads every face in a TrueType/OpenType font or collection (.ttf .otf .ttc .otc).
func readFaces(r io.ReaderAt) ([]face, error) {
	var tag [4]byte
	if _, err := r.ReadAt(tag[:], 0); err != nil {
		return nil, err
	}
	offsets := []int64{0}
	if string(tag[:]) == "ttcf" {
		var hdr [12]byte
		if _, err := r.ReadAt(hdr[:], 0); err != nil {
			return nil, err
		}
		n := min(binary.BigEndian.Uint32(hdr[8:12]), maxFaces)
		buf := make([]byte, 4*n)
		if _, err := r.ReadAt(buf, 12); err != nil {
			return nil, err
		}
		offsets = offsets[:0]
		for i := range n {
			offsets = append(offsets, int64(binary.BigEndian.Uint32(buf[4*i:])))
		}
	}
	var out []face
	for _, off := range offsets {
		f, err := readFace(r, off)
		if err == nil && f.family != "" {
			out = append(out, f)
		}
	}
	if len(out) == 0 {
		return nil, errNotFont
	}
	return out, nil
}

type tableRecord struct{ offset, length uint32 }

func readFace(r io.ReaderAt, base int64) (face, error) {
	var hdr [12]byte
	if _, err := r.ReadAt(hdr[:], base); err != nil {
		return face{}, err
	}
	switch v := binary.BigEndian.Uint32(hdr[0:4]); v {
	case 0x00010000, 0x4F54544F /* OTTO */, 0x74727565 /* true */ :
	default:
		return face{}, errNotFont
	}
	numTables := int(binary.BigEndian.Uint16(hdr[4:6]))
	if numTables > maxTables {
		return face{}, errNotFont
	}
	dir := make([]byte, 16*numTables)
	if _, err := r.ReadAt(dir, base+12); err != nil {
		return face{}, err
	}
	tables := map[string]tableRecord{}
	for i := range numTables {
		rec := dir[16*i:]
		tables[string(rec[0:4])] = tableRecord{offset: binary.BigEndian.Uint32(rec[8:12]), length: binary.BigEndian.Uint32(rec[12:16])}
	}

	var f face
	if t, ok := tables["name"]; ok && t.length <= maxNameTable {
		buf := make([]byte, t.length)
		if _, err := r.ReadAt(buf, int64(t.offset)); err == nil {
			f.family = familyName(buf)
		}
	}
	// post.isFixedPitch (offset 12) is the standard monospace flag.
	if t, ok := tables["post"]; ok && t.length >= 16 {
		var b [4]byte
		if _, err := r.ReadAt(b[:], int64(t.offset)+12); err == nil && binary.BigEndian.Uint32(b[:]) != 0 {
			f.monospace = true
		}
	}
	// Some fonts only say it in OS/2 PANOSE: family type 2 (Latin text), proportion 9 (monospaced).
	if t, ok := tables["OS/2"]; ok && !f.monospace && t.length >= 36 {
		var b [4]byte
		if _, err := r.ReadAt(b[:], int64(t.offset)+32); err == nil && b[0] == 2 && b[3] == 9 {
			f.monospace = true
		}
	}
	return f, nil
}

// familyName picks the best family name from a 'name' table: a Windows name in English
// first, then other Windows names, then Unicode, then Mac; on the same platform, the
// typographic family (ID 16) over the legacy family (ID 1).
func familyName(buf []byte) string {
	if len(buf) < 6 {
		return ""
	}
	count := int(binary.BigEndian.Uint16(buf[2:4]))
	storage := int(binary.BigEndian.Uint16(buf[4:6]))
	best, bestScore := "", -1
	for i := range count {
		rec := 6 + 12*i
		if rec+12 > len(buf) {
			break
		}
		platform := binary.BigEndian.Uint16(buf[rec:])
		encoding := binary.BigEndian.Uint16(buf[rec+2:])
		lang := binary.BigEndian.Uint16(buf[rec+4:])
		nameID := binary.BigEndian.Uint16(buf[rec+6:])
		length := int(binary.BigEndian.Uint16(buf[rec+8:]))
		offset := int(binary.BigEndian.Uint16(buf[rec+10:]))
		if nameID != 1 && nameID != 16 {
			continue
		}
		start := storage + offset
		if start < 0 || start+length > len(buf) {
			continue
		}
		raw := buf[start : start+length]
		var s string
		score := 0
		switch {
		case platform == 3 && (encoding == 1 || encoding == 10):
			s, score = utf16BE(raw), 20
			if lang == 0x409 {
				score += 10
			}
		case platform == 0:
			s, score = utf16BE(raw), 15
		case platform == 1 && encoding == 0:
			s, score = macRoman(raw), 10
		default:
			continue
		}
		if nameID == 16 {
			score += 5
		}
		if s = strings.TrimSpace(s); s != "" && score > bestScore {
			best, bestScore = s, score
		}
	}
	return best
}

func utf16BE(b []byte) string {
	u := make([]uint16, len(b)/2)
	for i := range u {
		u[i] = binary.BigEndian.Uint16(b[2*i:])
	}
	return string(utf16.Decode(u))
}

// macRoman decodes the ASCII range (family names in practice); other bytes become '?'.
func macRoman(b []byte) string {
	r := make([]rune, len(b))
	for i, c := range b {
		if c < 0x80 {
			r[i] = rune(c)
		} else {
			r[i] = '?'
		}
	}
	return string(r)
}
