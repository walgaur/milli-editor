package tray

import (
	"fmt"
	"reflect"
	"sync"
	"time"

	"fyne.io/systray"
	"github.com/godbus/dbus/v5"
)

// ui is the menu. One goroutine draws it (draw: it alone asks Milli for its state and
// touches the menu items), another handles clicks (clicks: it never waits on Milli, so
// the menu always answers). Actions run on their own goroutines and ask for a redraw.
type ui struct {
	o    Options
	bus  *dbus.Conn    // the session connection the icon lives on
	kick chan struct{} // asks the draw goroutine to draw now
	quit chan struct{} // closed when the tray is going away

	status, stopAll, moreRuns                  *systray.MenuItem
	open, copyLink, startStop, autostart, exit *systray.MenuItem
	website, issues                            *systray.MenuItem   // in About Milli
	slots                                      []*systray.MenuItem // one per running program shown

	mu      sync.Mutex
	last    State    // Milli's state as last drawn
	slotIDs []string // the program each slot shows
	note    string   // a message shown in place of the status, e.g. after a failed start
	notedAt time.Time
	working bool // starting or stopping
	failed  bool // the last start failed (red), until Milli runs or is started again
	resend  bool // send everything again on the next draw

	// Owned by the draw goroutine.
	drawn *frame
	menu  menuCache
}

// noteFor is how long a message stays in the status line.
const noteFor = 10 * time.Second

// frame is everything a drawing depends on: the same frame is not drawn twice.
type frame struct {
	st                         State
	note                       string
	working, failed, autostart bool
}

func (t *ui) ready() {
	systray.SetTitle("Milli")
	systray.SetIcon(iconStopped)
	// The status line stays enabled (a disabled item is greyed out, dot and all); clicking
	// it opens the editor.
	t.status = systray.AddMenuItem("Milli", "Open Milli in your browser")
	for range maxRunsShown {
		item := systray.AddMenuItem("", "")
		item.SetIcon(icon("stop"))
		item.Hide()
		t.slots = append(t.slots, item)
	}
	t.moreRuns = systray.AddMenuItem("", "Open the editor to see them all")
	t.moreRuns.Hide()
	t.stopAll = systray.AddMenuItem("Stop all programs", "Stop every program running in Milli")
	t.stopAll.Hide()
	systray.AddSeparator()
	t.open = systray.AddMenuItem("Open editor", "Open Milli in your browser (starting it if needed)")
	t.copyLink = systray.AddMenuItem("Copy link", "Copy the link to Milli")
	if !canCopy() {
		t.copyLink.Hide()
	}
	systray.AddSeparator()
	t.startStop = systray.AddMenuItem("Start Milli", "")
	t.autostart = systray.AddMenuItemCheckbox("Show in top bar at login", "Start this tray icon every time you log in", AutostartEnabled())
	systray.AddSeparator()
	t.addAbout()
	t.exit = systray.AddMenuItem("Quit tray icon", "Remove the icon; Milli itself keeps running")
	systray.SetOnTapped(func() { go t.openEditor() }) // a left click, on panels that support it

	// The same shared connection systray registered on: when it drops, the session is over.
	bus, err := dbus.SessionBus()
	if err != nil {
		t.o.Log.Warn("tray: no session bus; the icon won't notice a logout", "err", err)
	}
	t.bus = bus

	for i, slot := range t.slots {
		go func() {
			for range slot.ClickedCh {
				t.mu.Lock()
				id := ""
				if i < len(t.slotIDs) {
					id = t.slotIDs[i]
				}
				t.mu.Unlock()
				if id != "" {
					go t.stopRuns(id)
				}
			}
		}()
	}
	go t.draws()
	go t.clicks()
	// The library calls ready before it has finished registering on D-Bus, and what is
	// sent meanwhile (often the first tooltip) can be lost: send everything again once
	// it has settled.
	time.AfterFunc(time.Second, func() {
		t.mu.Lock()
		t.resend = true
		t.mu.Unlock()
		t.refresh()
	})
}

// addAbout adds the About Milli submenu: what `milli about` says (greyed out, to read), and
// the website and the issues page to open.
func (t *ui) addAbout() {
	a := t.o.About
	about := systray.AddMenuItem("About Milli", "")
	for _, line := range []string{a.Name + " " + a.Version, a.BuildLine(), "Made by " + a.Author, "License: " + a.License} {
		about.AddSubMenuItem(line, "").Disable()
	}
	t.website = about.AddSubMenuItem("Website", a.Homepage)
	t.issues = about.AddSubMenuItem("Report a problem", a.Issues)
}

// refresh asks for a redraw with a fresh state (never waits).
func (t *ui) refresh() {
	select {
	case t.kick <- struct{}{}:
	default: // one is already asked for
	}
}

// draws draws the menu now, every pollEvery, and whenever asked.
func (t *ui) draws() {
	tick := time.NewTicker(pollEvery)
	defer tick.Stop()
	for {
		t.draw()
		select {
		case <-t.quit:
			return
		case <-t.kick:
		case <-tick.C:
			// The session ended (logged out) without telling us: quit, or this process would
			// linger and hold the tray lock, so the next login's icon would never appear.
			if t.bus != nil && !t.bus.Connected() {
				t.o.Log.Info("tray: the desktop session ended")
				systray.Quit()
				return
			}
		}
	}
}

// draw asks Milli for its state and updates the menu, sending only what changed.
func (t *ui) draw() {
	st := t.o.Controller.State()
	autostart := AutostartEnabled()

	t.mu.Lock()
	if st.Running != t.last.Running && !t.working {
		t.note = "" // the state moved on: drop old messages
	}
	if st.Running {
		t.failed = false
	}
	// Why Milli didn't start stays until it does; anything else was read by now.
	if !t.working && !t.failed && time.Since(t.notedAt) > noteFor {
		t.note = ""
	}
	t.last = st
	t.slotIDs = t.slotIDs[:0]
	for i := 0; i < len(st.Runs) && i < len(t.slots); i++ {
		t.slotIDs = append(t.slotIDs, st.Runs[i].ID)
	}
	f := frame{st: st, note: t.note, working: t.working, failed: t.failed, autostart: autostart}
	resend := t.resend
	t.resend = false
	t.mu.Unlock()

	if resend {
		t.menu = menuCache{}
	} else if t.drawn != nil && reflect.DeepEqual(*t.drawn, f) {
		return
	}
	t.drawn = &f

	label := statusText(st)
	if f.note != "" {
		label = f.note
	}
	look := trayLook(st.Running, f.working, f.failed)
	m := &t.menu
	m.setTitle(t.status, label)
	m.setIcon(t.status, look.name, dot(look.name))
	m.setTray(look.name, look.icon, tooltip(st))
	m.setEnabled(t.copyLink, st.Running)
	if st.Running {
		m.setTitle(t.startStop, "Stop Milli")
	} else {
		m.setTitle(t.startStop, "Start Milli")
	}
	m.setEnabled(t.open, !f.working)
	m.setEnabled(t.startStop, !f.working)
	m.setChecked(t.autostart, f.autostart)

	now := time.Now()
	for i, slot := range t.slots {
		if i >= len(st.Runs) {
			m.setVisible(slot, false)
			continue
		}
		r := st.Runs[i]
		m.setTitle(slot, runLabel(r, now))
		m.setTooltip(slot, "Stop "+r.File+" ("+r.Folder+")")
		m.setVisible(slot, true)
	}
	if extra := len(st.Runs) - len(t.slots); extra > 0 {
		m.setTitle(t.moreRuns, fmt.Sprintf("…and %d more", extra))
		m.setVisible(t.moreRuns, true)
	} else {
		m.setVisible(t.moreRuns, false)
	}
	m.setVisible(t.stopAll, len(st.Runs) >= 2)
}

// clicks handles the menu's clicks. Anything that may wait runs on its own goroutine.
func (t *ui) clicks() {
	for {
		select {
		case <-t.quit:
			return
		case <-t.status.ClickedCh:
			go t.openEditor()
		case <-t.open.ClickedCh:
			go t.openEditor()
		case <-t.moreRuns.ClickedCh:
			go t.openEditor()
		case <-t.stopAll.ClickedCh:
			var ids []string
			for _, r := range t.current().Runs {
				ids = append(ids, r.ID)
			}
			go t.stopRuns(ids...)
		case <-t.copyLink.ClickedCh:
			if st := t.current(); st.Running {
				go func() {
					if err := copyText(st.Link); err != nil {
						t.setNote("Couldn't copy: " + err.Error())
					}
				}()
			}
		case <-t.startStop.ClickedCh:
			go t.toggleRunning()
		case <-t.autostart.ClickedCh:
			if err := SetAutostart(!AutostartEnabled(), t.o.Exe); err != nil {
				t.setNote("Couldn't change: " + err.Error())
			}
			t.refresh()
		case <-t.website.ClickedCh:
			go t.openPage(t.o.About.Homepage)
		case <-t.issues.ClickedCh:
			go t.openPage(t.o.About.Issues)
		case <-t.exit.ClickedCh:
			systray.Quit()
			return
		}
	}
}

// openPage opens a web page in the browser, saying so in the menu if it can't.
func (t *ui) openPage(link string) {
	if err := openURL(link); err != nil {
		t.setNote("Couldn't open the browser: " + err.Error())
	}
}

// current is Milli's state as last drawn.
func (t *ui) current() State {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.last
}

// stopRuns stops programs, then shows the new list.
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
	if err := openURL(st.Link); err != nil {
		t.setNote(err.Error())
	}
}

func (t *ui) toggleRunning() {
	if t.o.Controller.State().Running {
		t.setWorking(true, "Stopping…")
		defer t.setWorking(false, "")
		if err := t.o.Controller.Stop(); err != nil {
			t.setNote("Couldn't stop: " + err.Error())
			return
		}
		t.waitFor(false)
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

// setFailed shows a failed start: the message, and the red dot.
func (t *ui) setFailed(note string) {
	t.mu.Lock()
	t.failed = true
	t.mu.Unlock()
	t.setNote(note)
}

// setWorking shows that Milli is starting or stopping (amber, menu actions disabled).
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

// setNote shows a message in the status line for noteFor, or until the state changes.
func (t *ui) setNote(note string) {
	t.o.Log.Warn("tray", "message", note)
	t.mu.Lock()
	t.note, t.notedAt = note, time.Now()
	t.mu.Unlock()
	t.refresh()
}
