package terminal

import (
	"bytes"
	"fmt"
	"strconv"
)

// A full-screen program (vim, htop, less) turns terminal modes on as it starts: the
// alternate screen, application cursor keys, mouse reporting, bracketed paste, a hidden
// cursor. A page that attaches later (a reload) gets the last historyBytes of output,
// which may no longer hold those switches (htop redraws all the time). So the modes are
// followed as output goes by, and a page that attaches gets them as they are now, after the
// replay; a program on the alternate screen is then made to draw itself again (redraw).

// trackedModes are the DEC private modes followed (CSI ? n h sets one, CSI ? n l resets
// it), with their state when nothing has changed them.
var trackedModes = []struct {
	n  int
	on bool
}{
	{1, false},    // application cursor keys
	{25, true},    // cursor shown
	{1000, false}, // mouse: clicks
	{1002, false}, // mouse: drags
	{1003, false}, // mouse: all motion
	{1004, false}, // focus in/out
	{1006, false}, // mouse: SGR encoding
	{2004, false}, // bracketed paste
}

// altScreens are the modes that switch to the alternate screen.
var altScreens = []int{47, 1047, 1049}

// maxTail is the most of an escape sequence cut off at the end of a read that's kept for
// the next one (a longer one isn't a mode switch).
const maxTail = 64

type modes struct {
	on      map[int]bool
	alt     bool
	keypad  bool   // application keypad (ESC =), off with ESC >
	pending []byte // the start of a sequence the last read cut off
}

func newModes() *modes {
	m := &modes{on: map[int]bool{}}
	m.reset()
	return m
}

func (m *modes) reset() {
	for _, t := range trackedModes {
		m.on[t.n] = t.on
	}
	m.alt, m.keypad = false, false
}

// scan follows the mode switches in a piece of output.
func (m *modes) scan(data []byte) {
	if len(m.pending) > 0 {
		data = append(m.pending, data...)
		m.pending = nil
	}
	for {
		i := bytes.IndexByte(data, 0x1b)
		if i < 0 {
			return
		}
		data = data[i:]
		used, complete := m.sequence(data)
		if !complete {
			if len(data) <= maxTail {
				m.pending = append([]byte(nil), data...)
			}
			return
		}
		data = data[used:]
	}
}

// sequence reads the escape sequence at the start of b (b[0] is ESC): how many bytes it
// takes, or complete false when b ends before it does.
func (m *modes) sequence(b []byte) (used int, complete bool) {
	if len(b) < 2 {
		return 0, false
	}
	switch b[1] {
	case '=':
		m.keypad = true
		return 2, true
	case '>':
		m.keypad = false
		return 2, true
	case 'c': // full reset
		m.reset()
		return 2, true
	case '[':
	default:
		return 1, true
	}
	// CSI: parameters and intermediates (0x20-0x3f), then a final byte (0x40-0x7e).
	j := 2
	for j < len(b) && b[j] >= 0x20 && b[j] <= 0x3f {
		j++
	}
	if j == len(b) {
		return 0, false
	}
	final := b[j]
	if len(b) > 2 && b[2] == '?' && (final == 'h' || final == 'l') {
		for p := range bytes.SplitSeq(b[3:j], []byte(";")) {
			if n, err := strconv.Atoi(string(p)); err == nil {
				m.set(n, final == 'h')
			}
		}
	}
	return j + 1, true
}

func (m *modes) set(n int, on bool) {
	for _, a := range altScreens {
		if n == a {
			m.alt = on
			return
		}
	}
	if _, tracked := m.on[n]; tracked {
		m.on[n] = on
	}
}

// now is what puts a terminal in the modes as they are now (sent after the replay). The
// alternate screen is only switched to, never from (leaving it would move the cursor).
func (m *modes) now() []byte {
	var b bytes.Buffer
	if m.alt {
		b.WriteString("\x1b[?1049h")
	}
	for _, t := range trackedModes {
		state := byte('l')
		if m.on[t.n] {
			state = 'h'
		}
		fmt.Fprintf(&b, "\x1b[?%d%c", t.n, state)
	}
	if m.keypad {
		b.WriteString("\x1b=")
	} else {
		b.WriteString("\x1b>")
	}
	return b.Bytes()
}
