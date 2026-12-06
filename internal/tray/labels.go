package tray

import (
	"fmt"
	"path/filepath"
	"strconv"
	"time"
)

// look is how a state shows: its name (which also picks the menu's status dot) and the
// top-bar icon.
type look struct {
	name string
	icon []byte
}

// trayLook picks the state's look: starting/stopping (amber) over a failed start (red) over
// running (green) or stopped (grey).
func trayLook(running, working, failed bool) look {
	switch {
	case working:
		return look{"busy", iconBusy}
	case failed && !running:
		return look{"error", iconError}
	case running:
		return look{"running", iconRunning}
	default:
		return look{"stopped", iconStopped}
	}
}

// statusText is the state in words, e.g. "Running on port 7070".
func statusText(st State) string {
	if st.Running {
		return "Running on port " + strconv.Itoa(st.Port)
	}
	return "Stopped"
}

// tooltip is the icon's tooltip, e.g. "Milli: Running on port 7070 · 2 programs running".
func tooltip(st State) string {
	s := "Milli: " + statusText(st)
	switch n := len(st.Runs); {
	case n == 1:
		s += " · 1 program running"
	case n > 1:
		s += fmt.Sprintf(" · %d programs running", n)
	}
	return s
}

// runLabel is a program's menu entry, e.g. "Stop solve.py · since 14:02"; clicking it stops
// the program (a red stop icon sits beside it). It shows when the program started rather
// than a running timer, so the label stays the same while the program runs and the menu
// isn't redrawn under the pointer.
func runLabel(r Program, now time.Time) string {
	name := shortName(r.File, maxNameRunes)
	if r.Compiling {
		return "Stop " + name + " · compiling"
	}
	return "Stop " + name + " · since " + since(r.Started, now)
}

// shortName shortens a long file name in the middle, keeping its start and its extension:
// "my_really_long_binary_search_solution.py" → "my_really_long_bin…_solution.py".
func shortName(name string, max int) string {
	r := []rune(name)
	if len(r) <= max {
		return name
	}
	tail := max / 3
	if ext := []rune(filepath.Ext(name)); len(ext) > tail && len(ext) < max/2 {
		tail = len(ext) + 4
	}
	head := max - tail - 1
	return string(r[:head]) + "…" + string(r[len(r)-tail:])
}

// since formats a start time: "14:02" today, "3 Dec 14:02" on another day.
func since(t, now time.Time) string {
	if y, m, d := t.Date(); now.Year() == y && now.Month() == m && now.Day() == d {
		return t.Format("15:04")
	}
	return t.Format("2 Jan 15:04")
}
