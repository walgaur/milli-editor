// Package tray shows Milli in the desktop's top bar (a StatusNotifierItem, the standard
// tray icon on Linux): whether Milli runs, the programs it's running, and one click to open
// the editor, start or stop it. It runs as its own process (`milli tray`), only when the
// user turns it on.
//
// Files:
//   - tray.go: what the tray shows (State) and how it acts on Milli (Controller); Run.
//   - ui.go: the menu: one goroutine draws it, another handles clicks.
//   - menu.go: sends the panel only what changed.
//   - labels.go, icons.go: the words and pictures.
//   - milli.go: the Controller for this user's Milli (its lock file, API and service).
//   - desktop.go: the desktop: panel support, autostart at login, browser, clipboard.
package tray

import (
	"context"
	"log/slog"
	"time"

	"fyne.io/systray"

	"milli/internal/api"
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
	// State asks Milli how it is. It may take a few seconds (an HTTP request).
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
	Exe        string    // the milli executable, for "Show in top bar at login"
	About      api.About // for the About Milli submenu (the tray is the same program as Milli)
	Log        *slog.Logger
}

const (
	// pollEvery is how often Milli is asked for its state.
	pollEvery = 2 * time.Second
	// startWait is how long starting Milli may take.
	startWait = 10 * time.Second
	// maxRunsShown is how many running programs get their own menu entry.
	maxRunsShown = 8
	// maxNameRunes keeps a long file name from stretching the menu.
	maxNameRunes = 32
)

// Run shows the tray icon until Quit is chosen or ctx ends.
func Run(ctx context.Context, o Options) {
	if o.Log == nil {
		o.Log = slog.Default()
	}
	t := &ui{o: o, kick: make(chan struct{}, 1), quit: make(chan struct{})}
	stop := context.AfterFunc(ctx, systray.Quit)
	defer stop()
	systray.Run(t.ready, func() { close(t.quit) })
}
