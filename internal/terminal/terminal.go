// Package terminal runs the built-in terminal: shells on pseudo-terminals that keep running
// while pages come and go. A page attaches to a terminal over a WebSocket (ws.go): it first
// gets the terminal's recent output, then live output, and sends keystrokes and its size.
//
// Manager (this file) starts and ends terminals; Session (session.go) is one of them;
// shell.go picks the shell, folder and environment.
package terminal

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"milli/internal/api"
)

const (
	// MaxTerminals is how many terminals can run at once.
	MaxTerminals = 10
	// historyBytes is how much recent output a terminal keeps, replayed to a page that
	// attaches (a reload, or another tab taking over).
	historyBytes = 1 << 20
	// readSize is the most read from the terminal at once.
	readSize = 64 << 10
	// highWater is how much output may be sent but not yet shown by the page; past it,
	// reading the terminal pauses (and so does the program writing to it).
	highWater = 2 << 20
	// infoEvery is how often the title (what runs) and folder are looked at, while there
	// is output and for infoAfter after it.
	infoEvery = 400 * time.Millisecond
	infoAfter = 2 * time.Second
	// shutdownWait is how long Shutdown waits for shells to end before killing what's left.
	shutdownWait = time.Second
)

// ErrTooMany is returned by Start when MaxTerminals are running.
var ErrTooMany = fmt.Errorf("at most %d terminals can be open", MaxTerminals)

// Spec describes a terminal to start.
type Spec struct {
	Shell      []string // program and arguments (see Shell)
	Dir        string
	Env        []string // nil: Milli's environment (see Env)
	Cols, Rows int
}

// Manager runs the terminals. It is safe for concurrent use.
type Manager struct {
	mu       sync.Mutex
	sessions map[string]*Session
	order    []string // ids, oldest first
	starting int      // shells being started (they count towards MaxTerminals)
	closed   bool
	log      *slog.Logger
}

// NewManager returns an empty Manager. With MILLI_LOG=debug, log gets each shell's start and
// end (nil: nothing is logged).
func NewManager(log *slog.Logger) *Manager {
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	return &Manager{sessions: map[string]*Session{}, log: log}
}

// ErrEnded: the shell ended as soon as it started, as with a wrong shell setting.
var ErrEnded = errors.New("ended as soon as it started")

//lint:ignore ST1005 the page shows it as is; Milli is a name
var errStopping = errors.New("Milli is stopping")

// startWait is how long Start waits for a shell that ends at once (within a few ms).
const startWait = 50 * time.Millisecond

// Start starts a shell on a new pseudo-terminal. One that ends at once is ErrEnded, with
// what it said.
func (m *Manager) Start(spec Spec) (*Session, error) {
	if len(spec.Shell) == 0 {
		return nil, errors.New("no shell")
	}
	m.mu.Lock()
	switch {
	case m.closed:
		m.mu.Unlock()
		return nil, errStopping
	case len(m.sessions)+m.starting >= MaxTerminals:
		m.mu.Unlock()
		return nil, ErrTooMany
	}
	m.starting++ // the slot is taken; the shell starts without holding the lock
	m.mu.Unlock()

	s, err := start(spec, func(s *Session) {
		m.remove(s.ID)
		m.log.Debug("terminal ended", "id", s.ID, "code", s.exitStatus())
	})
	if err == nil {
		err = s.endedAtOnce()
	}
	if err != nil {
		m.log.Debug("terminal didn't start", "shell", spec.Shell[0], "err", err)
	} else {
		m.log.Debug("terminal started", "id", s.ID, "shell", s.shell)
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	m.starting--
	if err != nil {
		return nil, err
	}
	select {
	case <-s.done: // ended since: remove has run already, or is about to, and finds nothing
		return nil, fmt.Errorf("%s %w (Settings → Terminal)", s.shell, ErrEnded)
	default:
	}
	if m.closed {
		s.Close()
		return nil, errStopping
	}
	m.sessions[s.ID] = s
	m.order = append(m.order, s.ID)
	return s, nil
}

// Get returns a running terminal.
func (m *Manager) Get(id string) (*Session, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s, ok := m.sessions[id]
	return s, ok
}

// List returns the running terminals, oldest first.
func (m *Manager) List() []api.TerminalInfo {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]api.TerminalInfo, 0, len(m.order))
	for _, id := range m.order {
		title, cwd := m.sessions[id].Info()
		out = append(out, api.TerminalInfo{ID: id, Title: title, Cwd: cwd})
	}
	return out
}

// Busy counts the terminals with a program running in the foreground: restarting as a new
// version waits for them, since it would end them.
func (m *Manager) Busy() int {
	m.mu.Lock()
	sessions := make([]*Session, 0, len(m.sessions))
	for _, s := range m.sessions {
		sessions = append(sessions, s)
	}
	m.mu.Unlock()
	n := 0
	for _, s := range sessions {
		if s.Busy() {
			n++
		}
	}
	return n
}

// Close ends a terminal: its shell and the programs in its foreground get SIGHUP.
func (m *Manager) Close(id string) bool {
	s, ok := m.Get(id)
	if ok {
		s.Close()
	}
	return ok
}

// CloseAll ends every terminal (the terminal was turned off).
func (m *Manager) CloseAll() { m.closeAll(false) }

// Shutdown ends every terminal and lets no new one start (Milli is stopping). It waits a
// moment for the shells to end, then kills every process still running in a terminal's
// session, so jobs that ignore the hang-up (nohup) don't outlive Milli.
func (m *Manager) Shutdown() {
	all := m.closeAll(true)
	wait, cancel := context.WithTimeout(context.Background(), shutdownWait)
	defer cancel()
	for _, s := range all {
		select {
		case <-s.exited:
		case <-wait.Done(): // for the next ones too
		}
	}
	for _, s := range all {
		s.killSession()
	}
}

func (m *Manager) closeAll(final bool) []*Session {
	m.mu.Lock()
	if final {
		m.closed = true
	}
	all := make([]*Session, 0, len(m.sessions))
	for _, s := range m.sessions {
		all = append(all, s)
	}
	m.mu.Unlock()
	for _, s := range all {
		if final {
			s.stopping.Store(true)
		}
		s.Close()
	}
	return all
}

// Detach disconnects a page from every terminal (another page took the editor over).
func (m *Manager) Detach(client string) {
	m.mu.Lock()
	all := make([]*Session, 0, len(m.sessions))
	for _, s := range m.sessions {
		all = append(all, s)
	}
	m.mu.Unlock()
	for _, s := range all {
		s.detachClient(client)
	}
}

func (m *Manager) remove(id string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.sessions, id)
	for i, o := range m.order {
		if o == id {
			m.order = append(m.order[:i], m.order[i+1:]...)
			break
		}
	}
}
