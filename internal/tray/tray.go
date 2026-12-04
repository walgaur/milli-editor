// Package tray shows Milli in the desktop's top bar (a StatusNotifierItem, the standard
// tray icon on Linux): whether Milli runs, and one click to open the editor, start or stop
// it. It runs as its own process (`milli tray`), only when the user turns it on.
package tray

import (
	"context"
	_ "embed"
	"fmt"
	"log/slog"
	"strconv"
	"sync"
	"time"

	"fyne.io/systray"
	"github.com/godbus/dbus/v5"
)

//go:embed icons/icon.png
var iconRunning []byte

//go:embed icons/icon-stopped.png
var iconStopped []byte

// State is what the tray shows about Milli.
type State struct {
	Running bool
	Port    int
	Link    string // the link to open (with the token); "" when stopped
}

// Controller reads and changes Milli's state for the tray.
type Controller interface {
	State() State
	// Start starts Milli in the background (the service if it's set up).
	Start() error
	// Stop stops the running Milli.
	Stop() error
}

// Options configure Run.
type Options struct {
	Controller Controller
	Exe        string        // the milli executable, for "Start at login"
	Poll       time.Duration // how often the state is refreshed (default 2 s)
	Log        *slog.Logger
}

// startWait is how long "Open editor" waits for a stopped Milli to come up.
const startWait = 10 * time.Second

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

type ui struct {
	o   Options
	bus *dbus.Conn // the session connection the icon lives on

	status, open, copyLink, startStop, autostart, quit *systray.MenuItem

	mu      sync.Mutex
	shown   *State // what the menu shows now (nil before the first refresh)
	note    string // a message shown in place of the status, e.g. after a failed start
	working bool   // starting or stopping
}

func (t *ui) ready() {
	systray.SetTitle("Milli")
	systray.SetIcon(iconStopped)
	t.status = systray.AddMenuItem("Milli", "")
	t.status.Disable()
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

	t.bus, _ = dbus.SessionBus() // the same shared connection systray registered on
	t.refresh()
	go t.loop()
	// onReady runs before the library finishes registering on D-Bus, so the first tooltip
	// can be lost: draw everything once more when it's settled.
	time.AfterFunc(time.Second, func() {
		t.mu.Lock()
		t.shown = nil
		t.mu.Unlock()
		t.refresh()
	})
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
		case <-t.open.ClickedCh:
			go t.openEditor()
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
	t.setWorking(true, "Starting…")
	defer t.setWorking(false, "")
	if err := t.o.Controller.Start(); err != nil {
		t.setNote("Couldn't start: " + err.Error())
		return State{}, false
	}
	st, ok := t.waitFor(true)
	if !ok {
		t.setNote("Milli didn't start. Run `milli` in a terminal to see why.")
	}
	return st, ok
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
	t.mu.Unlock()
	t.refresh()
}

// setNote shows a message in the status line until the state next changes.
func (t *ui) setNote(note string) {
	t.o.Log.Warn("tray", "message", note)
	t.mu.Lock()
	t.note = note
	t.shown = nil // redraw
	t.mu.Unlock()
	t.refresh()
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
	if t.shown != nil && *t.shown == st && !t.working {
		return
	}
	if t.shown != nil && *t.shown != st && !t.working {
		t.note = "" // the state moved on: drop old messages
	}
	t.shown = &st

	label := statusLabel(st)
	if t.note != "" {
		label = t.note
	}
	t.status.SetTitle(label)
	systray.SetTooltip("Milli: " + statusText(st))
	if st.Running {
		systray.SetIcon(iconRunning)
		t.copyLink.Enable()
		t.startStop.SetTitle("Stop Milli")
	} else {
		systray.SetIcon(iconStopped)
		t.copyLink.Disable()
		t.startStop.SetTitle("Start Milli")
	}
	if t.working {
		t.open.Disable()
		t.startStop.Disable()
	} else {
		t.open.Enable()
		t.startStop.Enable()
	}
}

// statusLabel is the menu's first line, e.g. "● Running on port 7070".
func statusLabel(st State) string {
	if st.Running {
		return "● " + statusText(st)
	}
	return "○ " + statusText(st)
}

// statusText is the state in words, e.g. "Running on port 7070".
func statusText(st State) string {
	if st.Running {
		return "Running on port " + strconv.Itoa(st.Port)
	}
	return "Stopped"
}

// String is for logs and tests.
func (s State) String() string {
	return fmt.Sprintf("running=%v port=%d", s.Running, s.Port)
}
