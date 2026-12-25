package terminal

import (
	"strings"
	"testing"
)

func TestModes(t *testing.T) {
	m := newModes()
	// A switch cut in two by the reads; several modes in one; the cursor hidden; the keypad.
	m.scan([]byte("hello \x1b[?10"))
	m.scan([]byte("49h\x1b[?1000;1006h\x1b[?25l\x1b="))
	if !m.alt || !m.on[1000] || !m.on[1006] || m.on[25] || !m.keypad {
		t.Fatalf("modes: alt %v, %v, keypad %v", m.alt, m.on, m.keypad)
	}
	now := string(m.now())
	for _, want := range []string{"\x1b[?1049h", "\x1b[?1000h", "\x1b[?1006h", "\x1b[?25l", "\x1b[?2004l", "\x1b="} {
		if !strings.Contains(now, want) {
			t.Errorf("now() has no %q: %q", want, now)
		}
	}
	// Colours and other sequences are skipped; an untracked mode is ignored.
	m.scan([]byte("\x1b[31mred\x1b[0m\x1b[?7l\x1b[2J"))
	if _, tracked := m.on[7]; tracked {
		t.Error("autowrap tracked")
	}
	// Back to the normal screen: never switched from in now() (it would move the cursor).
	m.scan([]byte("\x1b[?1049l\x1b[?1000l"))
	if m.alt || m.on[1000] || strings.Contains(string(m.now()), "1049") {
		t.Fatalf("after leaving: alt %v, %q", m.alt, m.now())
	}
	// A full reset puts everything back.
	m.scan([]byte("\x1b[?2004h\x1bc"))
	if m.on[2004] || !m.on[25] || m.keypad {
		t.Fatalf("after a reset: %v, keypad %v", m.on, m.keypad)
	}
}
