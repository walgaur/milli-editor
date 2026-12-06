// Package tray shows Milli in the desktop's top bar (a StatusNotifierItem, the standard
// tray icon on Linux): whether Milli runs, the programs it's running, and one click to open
// the editor, start or stop it. It runs as its own process (`milli tray`), only when the
// user turns it on.
package tray

import (
	"context"
	_ "embed"
	"fmt"
	"log/slog"
	"path/filepath"
	"reflect"
	"strconv"
	"sync"
	"time"

	"fyne.io/systray"
	"github.com/godbus/dbus/v5"
)

// The top-bar icon: Milli's mark (an m and a text cursor) in white, the cursor in the state's
// colour. Made from SVG by scripts/make-icons.sh.
var (
	//go:embed icons/tray-running.png
	iconRunning []byte
	//go:embed icons/tray-stopped.png
	iconStopped []byte
	//go:embed icons/tray-error.png
	iconError []byte
	//go:embed icons/tray-busy.png
	iconBusy []byte
)

// Status dots for the menu's first line, in the same colours as the icon's cursor. Stopped is
// grey and darker than the green, so the two differ in lightness, not just hue.
var (
	dotRunning = dotPNG(0x3f, 0xb9, 0x50)    // green: running
	dotStopped = dotPNG(0x6e, 0x76, 0x81)    // grey: stopped
	dotError   = dotPNG(0xf2, 0x61, 0x5f)    // red: failed to start
	dotBusy    = dotPNG(0xe3, 0xb3, 0x41)    // amber: starting or stopping
	stopIcon   = squarePNG(0xf2, 0x61, 0x5f) // red: a running program's Stop
)

// State is what the tray shows about Milli.
type State struct {
	Running bool
	Port    int
	Link    string    // the link to open (with the token); "" when stopped
	Runs    []Program // programs running in Milli now
}

// Program is a program running in Milli.
type Program struct {
	ID        string
	File      string
	Folder    string
	Compiling bool
	Started   time.Time
}

// Controller reads and changes Milli's state for the tray.
type Controller interface {
	State() State
	// Start starts Milli in the background (the service if it's set up).
	Start() error
	// Stop stops the running Milli.
	Stop() error
	// StopRun stops one running program.
	StopRun(id string) error
}

// Options configure Run.
type Options struct {
	Controller Controller
	Exe        string        // the milli executable, for "Start at login"
	Poll       time.Duration // how often the state is refreshed (default 2 s)
	Log        *slog.Logger
}

const (
	// startWait is how long "Open editor" waits for a stopped Milli to come up.
	startWait = 10 * time.Second
	// maxRunsShown is how many running programs get their own menu entry.
	maxRunsShown = 8
	// maxNameRunes keeps a long file name from stretching the menu.
	maxNameRunes = 32
)

// Run shows the tray icon until Quit is chosen or ctx ends.
func Run(ctx context.Context, o Options) {
	if o.Poll <= 0 {
		o.Poll = 2 * time.Second
	}
	if o.Log == nil {
		o.Log = slog.Default()
	}
	t := &ui{o: o}
	stop := context.AfterFunc(ctx, systray.Quit)
	defer stop()
	systray.Run(t.ready, nil)
}

// runSlot is a menu entry for one running program; clicking it stops the program.
type runSlot struct {
	item *systray.MenuItem
	id   string // the program it shows now
}

type ui struct {
	o   Options
	bus *dbus.Conn // the session connection the icon lives on

	status, stopAll, moreRuns                  *systray.MenuItem
	open, copyLink, startStop, autostart, quit *systray.MenuItem
	slots                                      []*runSlot

	mu      sync.Mutex
	shown   *State // what the menu shows now (nil before the first refresh)
	note    string // a message shown in place of the status, e.g. after a failed start
	working bool   // starting or stopping
	failed  bool   // the last start failed (red), until Milli runs or is started again

	// What each menu item shows now. The library tells the panel the whole menu changed on
	// every setter call, and GNOME then rebuilds it, closing an open submenu; so only real
	// changes are sent.
	items             map[*systray.MenuItem]*itemView
	trayIcon, trayTip string
}

type itemView struct {
	title, tooltip, icon string
	visible, enabled     bool
}

func (t *ui) ready() {
	systray.SetTitle("Milli")
	systray.SetIcon(iconStopped)
	// The status line stays enabled (a disabled item is greyed out, dot and all); clicking
	// it opens the editor.
	t.status = systray.AddMenuItem("Milli", "Open Milli in your browser")
	for range maxRunsShown {
		item := systray.AddMenuItem("", "")
		item.SetIcon(stopIcon)
		item.Hide()
		t.slots = append(t.slots, &runSlot{item: item})
	}
	t.moreRuns = systray.AddMenuItem("", "Open the editor to see them all")
	t.moreRuns.Hide()
	t.stopAll = systray.AddMenuItem("Stop all programs", "Stop every program running in Milli")
	t.stopAll.Hide()
	systray.AddSeparator()
	t.open = systray.AddMenuItem("Open editor", "Open Milli in your browser (starting it if needed)")
	t.copyLink = systray.AddMenuItem("Copy link", "Copy the link to Milli, with its access token")
	if !CanCopy() {
		t.copyLink.Hide()
	}
	systray.AddSeparator()
	t.startStop = systray.AddMenuItem("Start Milli", "")
	t.autostart = systray.AddMenuItemCheckbox("Show in top bar at login", "Start this tray icon every time you log in", AutostartEnabled())
	systray.AddSeparator()
	t.quit = systray.AddMenuItem("Quit tray icon", "Remove the icon; Milli itself keeps running")
	systray.SetOnTapped(func() { go t.openEditor() }) // a left click, on panels that support it

	for _, s := range t.slots {
		go func() {
			for range s.item.ClickedCh {
				t.mu.Lock()
				id := s.id
				t.mu.Unlock()
				if id != "" {
					t.stopRuns(id)
				}
			}
		}()
	}

	t.bus, _ = dbus.SessionBus() // the same shared connection systray registered on
	t.refresh()
	go t.loop()
	// onReady runs before the library finishes registering on D-Bus, so the first tooltip
	// can be lost: draw everything once more when it's settled.
	time.AfterFunc(time.Second, t.redraw)
}

func (t *ui) loop() {
	tick := time.NewTicker(t.o.Poll)
	defer tick.Stop()
	for {
		select {
		case <-tick.C:
			// The session ended (logged out) without telling us: quit, or this process would
			// linger and hold the tray lock, so the next login's icon would never appear.
			if t.bus != nil && !t.bus.Connected() {
				t.o.Log.Info("tray: the desktop session ended")
				systray.Quit()
				return
			}
			t.refresh()
		case <-t.status.ClickedCh:
			go t.openEditor()
		case <-t.open.ClickedCh:
			go t.openEditor()
		case <-t.moreRuns.ClickedCh:
			go t.openEditor()
		case <-t.stopAll.ClickedCh:
			var ids []string
			for _, r := range t.o.Controller.State().Runs {
				ids = append(ids, r.ID)
			}
			go t.stopRuns(ids...)
		case <-t.copyLink.ClickedCh:
			if st := t.o.Controller.State(); st.Running {
				if err := CopyText(st.Link); err != nil {
					t.setNote("Couldn't copy: " + err.Error())
				}
			}
		case <-t.startStop.ClickedCh:
			go t.toggleRunning()
		case <-t.autostart.ClickedCh:
			on := !AutostartEnabled()
			if err := SetAutostart(on, t.o.Exe); err != nil {
				t.setNote("Couldn't change: " + err.Error())
			}
			t.refresh()
		case <-t.quit.ClickedCh:
			systray.Quit()
			return
		}
	}
}

// stopRuns stops programs, then shows the new list right away.
func (t *ui) stopRuns(ids ...string) {
	for _, id := range ids {
		if err := t.o.Controller.StopRun(id); err != nil {
			t.setNote("Couldn't stop: " + err.Error())
		}
	}
	time.Sleep(300 * time.Millisecond) // let the server notice the stopped processes
	t.refresh()
}

// openEditor opens the editor in the browser, starting Milli first if it's stopped.
func (t *ui) openEditor() {
	st := t.o.Controller.State()
	if !st.Running {
		var ok bool
		if st, ok = t.start(); !ok {
			return
		}
	}
	if err := OpenURL(st.Link); err != nil {
		t.setNote(err.Error())
	}
}

func (t *ui) toggleRunning() {
	if t.o.Controller.State().Running {
		t.setWorking(true, "Stopping…")
		if err := t.o.Controller.Stop(); err != nil {
			t.setNote("Couldn't stop: " + err.Error())
		}
		t.waitFor(false)
		t.setWorking(false, "")
		return
	}
	t.start()
}

// start starts Milli and waits until it runs.
func (t *ui) start() (State, bool) {
	t.mu.Lock()
	t.failed = false
	t.mu.Unlock()
	t.setWorking(true, "Starting…")
	defer t.setWorking(false, "")
	if err := t.o.Controller.Start(); err != nil {
		t.setFailed("Couldn't start: " + err.Error())
		return State{}, false
	}
	st, ok := t.waitFor(true)
	if !ok {
		t.setFailed("Milli didn't start. Run `milli` in a terminal to see why.")
	}
	return st, ok
}

// setFailed shows a failed start: the message, and the red dot.
func (t *ui) setFailed(note string) {
	t.mu.Lock()
	t.failed = true
	t.mu.Unlock()
	t.setNote(note)
}

// waitFor polls until Milli's running state is want, for up to startWait.
func (t *ui) waitFor(want bool) (State, bool) {
	deadline := time.Now().Add(startWait)
	for {
		st := t.o.Controller.State()
		if st.Running == want {
			return st, true
		}
		if time.Now().After(deadline) {
			return st, false
		}
		time.Sleep(200 * time.Millisecond)
	}
}

func (t *ui) setWorking(on bool, note string) {
	t.mu.Lock()
	t.working = on
	if on {
		t.note = note
	} else if t.note == "Starting…" || t.note == "Stopping…" {
		t.note = ""
	}
	t.shown = nil
	t.mu.Unlock()
	t.refresh()
}

// setNote shows a message in the status line until the state next changes.
func (t *ui) setNote(note string) {
	t.o.Log.Warn("tray", "message", note)
	t.mu.Lock()
	t.note = note
	t.shown = nil
	t.mu.Unlock()
	t.refresh()
}

// redraw sends everything again (the first sends can be lost while registering).
func (t *ui) redraw() {
	t.mu.Lock()
	t.shown = nil
	t.items = nil
	t.trayIcon, t.trayTip = "", ""
	t.mu.Unlock()
	t.refresh()
}

// view returns what an item is known to show; nil until it's been set (caller holds t.mu).
func (t *ui) view(it *systray.MenuItem) (*itemView, bool) {
	if t.items == nil {
		t.items = map[*systray.MenuItem]*itemView{}
	}
	v, ok := t.items[it]
	if !ok {
		v = &itemView{}
		t.items[it] = v
	}
	return v, ok
}

func (t *ui) setTitle(it *systray.MenuItem, title string) {
	if v, known := t.view(it); !known || v.title != title {
		v.title = title
		it.SetTitle(title)
	}
}

func (t *ui) setTooltip(it *systray.MenuItem, tip string) {
	if v, known := t.view(it); !known || v.tooltip != tip {
		v.tooltip = tip
		it.SetTooltip(tip)
	}
}

func (t *ui) setIcon(it *systray.MenuItem, name string, data []byte) {
	if v, known := t.view(it); !known || v.icon != name {
		v.icon = name
		it.SetIcon(data)
	}
}

func (t *ui) setVisible(it *systray.MenuItem, visible bool) {
	if v, known := t.view(it); !known || v.visible != visible {
		v.visible = visible
		if visible {
			it.Show()
		} else {
			it.Hide()
		}
	}
}

func (t *ui) setEnabled(it *systray.MenuItem, enabled bool) {
	if v, known := t.view(it); !known || v.enabled != enabled {
		v.enabled = enabled
		if enabled {
			it.Enable()
		} else {
			it.Disable()
		}
	}
}

func (t *ui) setTray(icon string, data []byte, tip string) {
	if t.trayIcon != icon {
		t.trayIcon = icon
		systray.SetIcon(data)
	}
	if t.trayTip != tip {
		t.trayTip = tip
		systray.SetTooltip(tip)
	}
}

// refresh updates the menu from Milli's state, touching only what changed.
func (t *ui) refresh() {
	st := t.o.Controller.State()
	t.mu.Lock()
	defer t.mu.Unlock()
	if AutostartEnabled() != t.autostart.Checked() {
		if AutostartEnabled() {
			t.autostart.Check()
		} else {
			t.autostart.Uncheck()
		}
	}
	if t.shown != nil && reflect.DeepEqual(*t.shown, st) {
		return
	}
	if t.shown != nil && t.shown.Running != st.Running && !t.working {
		t.note = "" // the state moved on: drop old messages
	}
	t.shown = &st

	if st.Running {
		t.failed = false
	}
	label := statusText(st)
	if t.note != "" {
		label = t.note
	}
	look := trayLook(st.Running, t.working, t.failed)
	t.setTitle(t.status, label)
	t.setIcon(t.status, look.name, look.dot)
	t.setTray(look.name, look.icon, tooltip(st))
	if st.Running {
		t.setEnabled(t.copyLink, true)
		t.setTitle(t.startStop, "Stop Milli")
	} else {
		t.setEnabled(t.copyLink, false)
		t.setTitle(t.startStop, "Start Milli")
	}
	t.setEnabled(t.open, !t.working)
	t.setEnabled(t.startStop, !t.working)
	t.showRuns(st.Runs)
}

// showRuns fills the program entries (caller holds t.mu).
func (t *ui) showRuns(runs []Program) {
	for i, s := range t.slots {
		if i >= len(runs) {
			s.id = ""
			t.setVisible(s.item, false)
			continue
		}
		r := runs[i]
		s.id = r.ID
		t.setTitle(s.item, runLabel(r, time.Now()))
		t.setTooltip(s.item, "Stop "+r.File+" ("+r.Folder+")")
		t.setVisible(s.item, true)
	}
	if extra := len(runs) - len(t.slots); extra > 0 {
		t.setTitle(t.moreRuns, fmt.Sprintf("…and %d more", extra))
		t.setVisible(t.moreRuns, true)
	} else {
		t.setVisible(t.moreRuns, false)
	}
	t.setVisible(t.stopAll, len(runs) >= 2)
}

// look is how a state shows: the top-bar icon and the menu's status dot.
type look struct {
	name      string
	icon, dot []byte
}

// trayLook picks the state's look: starting/stopping (amber) over a failed start (red) over
// running (green) or stopped (grey).
func trayLook(running, working, failed bool) look {
	switch {
	case working:
		return look{"busy", iconBusy, dotBusy}
	case failed && !running:
		return look{"error", iconError, dotError}
	case running:
		return look{"running", iconRunning, dotRunning}
	default:
		return look{"stopped", iconStopped, dotStopped}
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

// String is for logs and tests.
func (s State) String() string {
	return fmt.Sprintf("running=%v port=%d runs=%d", s.Running, s.Port, len(s.Runs))
}
