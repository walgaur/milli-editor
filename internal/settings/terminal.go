package settings

import (
	"strings"
	"unicode"

	"milli/internal/api"
)

// Terminal layout limits.
const (
	// At most this many tabs, panes per tab and nested splits (the terminal package bounds
	// how many terminals run).
	maxTerminalTabs = 10
	maxPanesPerTab  = 4
	maxSplitDepth   = 3
)

// cleanTerminalLayout keeps a terminal layout in range: sizes, a few tabs of a few panes,
// splits that are "row" or "column" with one size per pane.
func cleanTerminalLayout(l api.TerminalLayout) api.TerminalLayout {
	if l.DropdownHeight == 0 {
		l.DropdownHeight = 45
	}
	l.DropdownHeight = clamp(l.DropdownHeight, 10, 95)
	if l.PanelHeight == 0 {
		l.PanelHeight = 260
	}
	l.PanelHeight = clamp(l.PanelHeight, 80, 4000)
	tabs := []api.TerminalTab{}
	for _, t := range l.Tabs {
		leaves := 0
		root, ok := cleanPane(t.Root, 0, &leaves)
		if !ok || len(tabs) == maxTerminalTabs {
			continue
		}
		t.Root = root
		t.Focused = cleanID(t.Focused)
		t.Name = cleanTabName(t.Name)
		tabs = append(tabs, t)
	}
	l.Tabs = tabs
	l.Active = clamp(l.Active, 0, max(len(tabs)-1, 0))
	if len(tabs) == 0 {
		l.Maximized = false
	}
	return l
}

// maxTabNameLength bounds a terminal tab's name (in characters).
const maxTabNameLength = 40

// cleanTabName trims a tab name, drops control characters and keeps it short.
func cleanTabName(name string) string {
	name = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, name)
	name = strings.TrimSpace(name)
	if r := []rune(name); len(r) > maxTabNameLength {
		name = strings.TrimSpace(string(r[:maxTabNameLength]))
	}
	return name
}

// cleanPane cleans one pane; ok is false if nothing usable is left of it.
func cleanPane(p api.TerminalPane, depth int, leaves *int) (api.TerminalPane, bool) {
	if p.Split == "" {
		if *leaves >= maxPanesPerTab {
			return api.TerminalPane{}, false
		}
		*leaves++
		cwd := p.Cwd
		if len(cwd) > 4096 || strings.ContainsAny(cwd, "\x00\n\r") || !strings.HasPrefix(cwd, "/") {
			cwd = ""
		}
		return api.TerminalPane{Session: cleanID(p.Session), Cwd: cwd}, true
	}
	if (p.Split != "row" && p.Split != "column") || depth >= maxSplitDepth {
		return api.TerminalPane{}, false
	}
	out := api.TerminalPane{Split: p.Split}
	var sizes []float64
	for i, c := range p.Children {
		child, ok := cleanPane(c, depth+1, leaves)
		if !ok {
			continue
		}
		size := 0.0
		if i < len(p.Sizes) {
			size = p.Sizes[i]
		}
		out.Children = append(out.Children, child)
		sizes = append(sizes, size)
	}
	switch len(out.Children) {
	case 0:
		return api.TerminalPane{}, false
	case 1:
		return out.Children[0], true // a split of one is just that pane
	}
	// Sizes: fractions that add up to 1, none tiny; otherwise equal.
	total := 0.0
	for _, v := range sizes {
		if v < 0.05 || v > 1 {
			total = -1
			break
		}
		total += v
	}
	for i := range sizes {
		if total <= 0 {
			sizes[i] = 1 / float64(len(sizes))
		} else {
			sizes[i] /= total
		}
	}
	out.Sizes = sizes
	return out, true
}

// cleanID keeps a terminal id if it looks like one.
func cleanID(id string) string {
	if len(id) > 64 || strings.ContainsFunc(id, func(r rune) bool {
		return (r < 'a' || r > 'z') && (r < '0' || r > '9') && r != '-'
	}) {
		return ""
	}
	return id
}
