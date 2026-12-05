// Package terminal runs the built-in terminal: shells on pseudo-terminals that keep running
// while pages come and go. A page attaches to a terminal over a WebSocket: it first gets
// the terminal's recent output, then live output, and sends keystrokes and its size.
package terminal

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
	"unsafe"

	"github.com/creack/pty"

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
	// infoEvery is how often the title (what runs) and folder are looked at.
	infoEvery = 400 * time.Millisecond
	// infoAfter is how long after the last output they're still looked at.
	infoAfter = 2 * time.Second
)

// ErrTooMany is returned by Start when MaxTerminals are running.
var ErrTooMany = fmt.Errorf("at most %d terminals can be open", MaxTerminals)

// Spec describes a terminal to start.
type Spec struct {
	Shell      []string // program and arguments
	Dir        string
	Env        []string // nil: milli's environment
	Cols, Rows int
}

// Manager runs the terminals.
type Manager struct {
	mu       sync.Mutex
	sessions map[string]*Session
	order    []string // ids, oldest first
	closed   bool
}

// NewManager returns an empty Manager.
func NewManager() *Manager { return &Manager{sessions: map[string]*Session{}} }

// Start starts a shell on a new pseudo-terminal.
func (m *Manager) Start(spec Spec) (*Session, error) {
	if len(spec.Shell) == 0 {
		return nil, errors.New("no shell")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return nil, errors.New("milli is stopping")
	}
	if len(m.sessions) >= MaxTerminals {
		return nil, ErrTooMany
	}
	s, err := start(spec)
	if err != nil {
		return nil, err
	}
	s.onExit = func() { m.remove(s.ID) }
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

// Shutdown ends every terminal; no new ones start afterwards (milli is stopping).
func (m *Manager) Shutdown() { m.closeAll(true) }

func (m *Manager) closeAll(final bool) {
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
		s.Close()
	}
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

// Session is one running terminal.
type Session struct {
	ID    string
	shell string // the shell's name, the title when nothing else runs
	cmd   *exec.Cmd
	pty   *os.File

	mu      sync.Mutex
	history []byte
	att     *attachment
	title   string
	cwd     string

	lastOutput atomic.Int64 // when there was output (UnixNano)
	done       chan struct{}
	exitCode   int
	onExit     func()
	closing    sync.Once
}

func start(spec Spec) (*Session, error) {
	master, tty, err := pty.Open()
	if err != nil {
		return nil, fmt.Errorf("open a pseudo-terminal: %w", err)
	}
	defer tty.Close()
	if err := setSize(master, spec.Cols, spec.Rows); err != nil {
		master.Close()
		return nil, err
	}
	cmd := exec.Command(spec.Shell[0], spec.Shell[1:]...)
	cmd.Dir = spec.Dir
	cmd.Env = spec.Env
	cmd.Stdin, cmd.Stdout, cmd.Stderr = tty, tty, tty
	// Its own session, with the terminal as its controlling terminal (job control, ^C).
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true, Setctty: true}
	if err := cmd.Start(); err != nil {
		master.Close()
		return nil, fmt.Errorf("start %s: %w", spec.Shell[0], err)
	}
	s := &Session{
		ID:    newID(),
		shell: filepath.Base(spec.Shell[0]),
		cmd:   cmd,
		pty:   master,
		done:  make(chan struct{}),
		cwd:   spec.Dir,
	}
	s.title = s.shell
	readDone := make(chan struct{})
	go func() {
		defer close(readDone)
		s.readLoop()
	}()
	go s.watchInfo()
	go func() {
		err := cmd.Wait()
		// Let the last output through; a background job may keep the terminal open, so
		// closing it is what ends the reading.
		select {
		case <-readDone:
		case <-time.After(300 * time.Millisecond):
		}
		_ = master.Close()
		select {
		case <-readDone:
		case <-time.After(5 * time.Second): // a page that stopped reading: don't wait on it
		}
		s.mu.Lock()
		s.exitCode = exitCode(cmd.ProcessState, err)
		s.mu.Unlock()
		close(s.done)
		if s.onExit != nil {
			s.onExit()
		}
	}()
	return s, nil
}

func exitCode(ps *os.ProcessState, err error) int {
	if ps == nil {
		if err != nil {
			return -1
		}
		return 0
	}
	if ws, ok := ps.Sys().(syscall.WaitStatus); ok && ws.Signaled() {
		return 128 + int(ws.Signal())
	}
	return ps.ExitCode()
}

// Close ends the terminal. Closing the pseudo-terminal hangs it up: the shell and the
// programs in its foreground get SIGHUP. Whatever is still running a moment later is killed.
func (s *Session) Close() {
	s.closing.Do(func() {
		pid := s.cmd.Process.Pid
		_ = syscall.Kill(-pid, syscall.SIGHUP)
		_ = s.pty.Close()
		go func() {
			select {
			case <-s.done:
			case <-time.After(3 * time.Second):
				_ = syscall.Kill(-pid, syscall.SIGKILL)
			}
		}()
	})
}

// Done is closed once the terminal has ended.
func (s *Session) Done() <-chan struct{} { return s.done }

// ExitCode is the shell's exit status, once Done.
func (s *Session) ExitCode() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.exitCode
}

// Info returns what runs in the terminal ("zsh", "vim") and its shell's folder.
func (s *Session) Info() (title, cwd string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.title, s.cwd
}

// Write sends keystrokes (or pasted text) to the terminal.
func (s *Session) Write(p []byte) error {
	_, err := s.pty.Write(p)
	return err
}

// Resize sets the terminal's size; the program in it gets SIGWINCH.
func (s *Session) Resize(cols, rows int) error { return setSize(s.pty, cols, rows) }

func (s *Session) readLoop() {
	buf := make([]byte, readSize)
	for {
		n, err := s.pty.Read(buf)
		if n > 0 {
			data := append([]byte(nil), buf[:n]...)
			s.mu.Lock()
			s.remember(data)
			att := s.att
			s.mu.Unlock()
			s.lastOutput.Store(time.Now().UnixNano())
			if att != nil {
				att.send(data)
			}
		}
		if err != nil {
			return
		}
	}
}

// remember keeps the most recent output, cut at a line start so a replay doesn't begin in
// the middle of a line or an escape sequence.
func (s *Session) remember(data []byte) {
	s.history = append(s.history, data...)
	if over := len(s.history) - historyBytes; over > 0 {
		cut := over
		if i := indexByte(s.history[over:], '\n'); i >= 0 && i < 4096 {
			cut = over + i + 1
		}
		s.history = append(s.history[:0:0], s.history[cut:]...)
	}
}

func indexByte(b []byte, c byte) int {
	for i, x := range b {
		if x == c {
			return i
		}
	}
	return -1
}

// watchInfo follows what runs in the terminal and its shell's folder, and tells the page.
func (s *Session) watchInfo() {
	t := time.NewTicker(infoEvery)
	defer t.Stop()
	for {
		select {
		case <-s.done:
			return
		case <-t.C:
		}
		// Looked at while there's output and for a little while after (a program
		// started by Enter may take a moment to become the foreground one).
		if time.Since(time.Unix(0, s.lastOutput.Load())) > infoAfter {
			continue
		}
		title, cwd := s.lookInfo()
		s.mu.Lock()
		changed := title != s.title || cwd != s.cwd
		s.title, s.cwd = title, cwd
		att := s.att
		s.mu.Unlock()
		if changed && att != nil {
			att.control(infoMessage(title, cwd))
		}
	}
}

// lookInfo reads the foreground program's name and the shell's folder from /proc.
func (s *Session) lookInfo() (title, cwd string) {
	pid := s.cmd.Process.Pid
	title = s.shell
	if pgrp, err := foreground(s.pty); err == nil && pgrp > 0 && pgrp != pid {
		if comm, err := os.ReadFile("/proc/" + strconv.Itoa(pgrp) + "/comm"); err == nil {
			if name := strings.TrimSpace(string(comm)); name != "" {
				title = name
			}
		}
	}
	cwd, _ = os.Readlink("/proc/" + strconv.Itoa(pid) + "/cwd")
	return title, cwd
}

func newID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// setSize and foreground use the descriptor without (*os.File).Fd, which would switch the
// pseudo-terminal to blocking reads that closing it no longer interrupts.
func setSize(f *os.File, cols, rows int) error {
	ws := struct{ rows, cols, x, y uint16 }{uint16(clamp(rows, 2, 1000)), uint16(clamp(cols, 2, 1000)), 0, 0}
	return ioctl(f, syscall.TIOCSWINSZ, unsafe.Pointer(&ws))
}

func foreground(f *os.File) (int, error) {
	var pgrp int32
	err := ioctl(f, syscall.TIOCGPGRP, unsafe.Pointer(&pgrp))
	return int(pgrp), err
}

func ioctl(f *os.File, req uintptr, arg unsafe.Pointer) error {
	sc, err := f.SyscallConn()
	if err != nil {
		return err
	}
	var errno syscall.Errno
	if err := sc.Control(func(fd uintptr) {
		_, _, errno = syscall.Syscall(syscall.SYS_IOCTL, fd, req, uintptr(arg))
	}); err != nil {
		return err
	}
	if errno != 0 {
		return errno
	}
	return nil
}

func clamp(v, lo, hi int) int { return min(max(v, lo), hi) }
