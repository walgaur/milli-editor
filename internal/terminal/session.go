package terminal

import (
	"bytes"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
	"unicode"

	"github.com/creack/pty"

	"milli/internal/api"
	"milli/internal/process"
)

// Session is one running terminal.
type Session struct {
	ID    string
	shell string // the shell's name, the title when nothing else runs
	cmd   *exec.Cmd
	pty   *os.File

	mu      sync.Mutex
	history []byte // recent output (up to twice historyBytes; see remember)
	modes   *modes // the terminal modes the output has set (modes.go)
	att     *attachment
	// attached: a page has been connected, so it was sent the output so far.
	attached   bool
	typed      []byte // input not written to the terminal yet (inputLoop)
	cols, rows int    // the size the page asked for last
	title      string
	cwd        string

	lastOutput atomic.Int64  // when there was output (UnixNano)
	wake       chan struct{} // output arrived: look at the title and folder
	typedMore  chan struct{} // input arrived: inputLoop writes it
	exited     chan struct{} // closed once the shell has exited and been reaped
	done       chan struct{} // closed once its last output was read: the terminal is gone
	exitCode   int
	closing    sync.Once
	// stopping: closed because Milli is stopping (or restarting as a new version), not
	// ended by the user; the page isn't told it exited.
	stopping atomic.Bool
}

// start starts a shell on a new pseudo-terminal. onExit is called once it has ended.
func start(spec Spec, onExit func(*Session)) (*Session, error) {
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
		modes:     newModes(),
		ID:        newID(),
		shell:     filepath.Base(spec.Shell[0]),
		cmd:       cmd,
		pty:       master,
		wake:      make(chan struct{}, 1),
		typedMore: make(chan struct{}, 1),
		exited:    make(chan struct{}),
		done:      make(chan struct{}),
		cwd:       spec.Dir,
		cols:      spec.Cols,
		rows:      spec.Rows,
	}
	s.title = s.shell
	readDone := make(chan struct{})
	go func() {
		defer close(readDone)
		s.readLoop()
	}()
	go s.watchInfo()
	go s.inputLoop()
	go func() {
		err := cmd.Wait()
		s.mu.Lock()
		s.exitCode = exitCode(cmd.ProcessState, err)
		s.mu.Unlock()
		close(s.exited)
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
		close(s.done)
		onExit(s)
	}()
	return s, nil
}

// endedAtOnce waits startWait to see whether the shell ends, and then says so (ErrEnded).
func (s *Session) endedAtOnce() error {
	select {
	case <-s.exited:
	case <-time.After(startWait):
		return nil
	}
	<-s.done // its output is read
	s.mu.Lock()
	said := firstLine(s.history)
	s.mu.Unlock()
	if said != "" {
		return fmt.Errorf("%s %w: %s (Settings → Terminal)", s.shell, ErrEnded, said)
	}
	return fmt.Errorf("%s %w (Settings → Terminal)", s.shell, ErrEnded)
}

// escapes are the sequences a program sends for colours, titles and modes.
var escapes = regexp.MustCompile(`\x1b(\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(\x07|\x1b\\)?|[^\[\]])`)

// firstLine is the first line of a terminal's output with text in it, as plain text: where
// programs say what's wrong (their usage follows).
func firstLine(out []byte) string {
	const most = 200 // characters
	text := escapes.ReplaceAllString(strings.ToValidUTF8(string(out), ""), "")
	for line := range strings.Lines(text) {
		line = strings.Join(strings.FieldsFunc(line, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }), " ")
		if r := []rune(line); len(r) > most {
			return string(r[:most]) + "…"
		}
		if line != "" {
			return line
		}
	}
	return ""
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
// programs in its foreground get SIGHUP. If the shell is still there a moment later, its
// process group is killed.
func (s *Session) Close() {
	s.closing.Do(func() {
		pid := s.cmd.Process.Pid
		_ = syscall.Kill(-pid, syscall.SIGHUP)
		_ = s.pty.Close()
		go func() {
			select {
			case <-s.exited: // reaped: its id may belong to another program by now
			case <-time.After(3 * time.Second):
				_ = syscall.Kill(-pid, syscall.SIGKILL)
			}
		}()
	})
}

// sessionOf is a process's session id, or 0.
func sessionOf(pid int) int {
	st, _ := process.ReadStat(pid)
	return st.Session
}

// exitStatus is the shell's exit status, once it has exited.
func (s *Session) exitStatus() int {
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

// maxInput is the most input that waits for a program that isn't reading it.
const maxInput = 16 << 20

// input takes keystrokes (or pasted text) for the terminal. It never waits: a program that
// isn't reading its input must not hold up what else the page says (its acks, which keep the
// output coming). Past maxInput, input is dropped.
func (s *Session) input(p []byte) {
	s.mu.Lock()
	if len(s.typed)+len(p) <= maxInput {
		s.typed = append(s.typed, p...)
	}
	s.mu.Unlock()
	select {
	case s.typedMore <- struct{}{}:
	default:
	}
}

// inputLoop writes the input to the terminal, in order, until the terminal is gone.
func (s *Session) inputLoop() {
	for {
		select {
		case <-s.done:
			return
		case <-s.typedMore:
		}
		s.mu.Lock()
		p := s.typed
		s.typed = nil
		s.mu.Unlock()
		if _, err := s.pty.Write(p); err != nil {
			return
		}
	}
}

// resize sets the terminal's size; the program in it gets SIGWINCH.
func (s *Session) resize(cols, rows int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.cols, s.rows = cols, rows
	return setSize(s.pty, cols, rows)
}

// fullScreen reports whether a program is on the alternate screen (vim, htop, less).
func (s *Session) fullScreen() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.modes.alt
}

// redrawDelay is how long the program gets to draw at the smaller size before the right
// one comes back.
const redrawDelay = 60 * time.Millisecond

// redraw makes a full-screen program draw itself again: setting the same size again tells it
// nothing, so the terminal is made one row shorter, then given the size it should have (the
// page may have asked for another meanwhile).
func (s *Session) redraw() {
	set := func(shorter int) {
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.rows >= 3 {
			_ = setSize(s.pty, s.cols, s.rows-shorter)
		}
	}
	set(1)
	time.Sleep(redrawDelay)
	set(0)
}

func (s *Session) readLoop() {
	buf := make([]byte, readSize)
	for {
		n, err := s.pty.Read(buf)
		if n > 0 {
			data := append([]byte(nil), buf[:n]...)
			s.mu.Lock()
			s.remember(data)
			s.modes.scan(data)
			att := s.att
			s.mu.Unlock()
			s.lastOutput.Store(time.Now().UnixNano())
			select {
			case s.wake <- struct{}{}:
			default:
			}
			if att != nil {
				att.send(data)
			}
		}
		if err != nil {
			return
		}
	}
}

// remember keeps recent output. It lets the history grow to twice historyBytes before
// trimming it back, so a flood of output copies it rarely, not on every read.
func (s *Session) remember(data []byte) {
	s.history = append(s.history, data...)
	if len(s.history) > 2*historyBytes {
		s.history = append(s.history[:0:0], recent(s.history)...)
	}
}

// replay is the output a page that attaches gets: the last historyBytes.
func (s *Session) replay() []byte { return append([]byte(nil), recent(s.history)...) }

// recent is the last historyBytes of b, starting at a line (so a replay doesn't begin in
// the middle of a line or an escape sequence).
func recent(b []byte) []byte {
	over := len(b) - historyBytes
	if over <= 0 {
		return b
	}
	if i := bytes.IndexByte(b[over:], '\n'); i >= 0 && i < 4096 {
		over += i + 1
	}
	return b[over:]
}

// watchInfo follows what runs in the terminal and its shell's folder, and tells the page.
// It looks while there is output and for a little while after (a program started by
// Enter may take a moment to become the foreground one), and not at all when idle.
func (s *Session) watchInfo() {
	for {
		select {
		case <-s.done:
			return
		case <-s.wake:
		}
		t := time.NewTicker(infoEvery)
		for time.Since(time.Unix(0, s.lastOutput.Load())) <= infoAfter {
			select {
			case <-s.done:
				t.Stop()
				return
			case <-t.C:
			}
			s.updateInfo()
		}
		t.Stop()
	}
}

func (s *Session) updateInfo() {
	title, cwd := s.lookInfo()
	s.mu.Lock()
	changed := title != s.title || cwd != s.cwd
	s.title, s.cwd = title, cwd
	att := s.att
	s.mu.Unlock()
	if changed && att != nil {
		att.control(api.TerminalMessage{Type: api.TerminalSaysInfo, Title: title, Cwd: cwd})
	}
}

// Busy reports whether a program runs in the terminal's foreground (a build, a dev server,
// `sudo dnf upgrade`): not just the shell waiting for a command.
func (s *Session) Busy() bool {
	select {
	case <-s.exited:
		return false
	default:
	}
	pgrp, err := foreground(s.pty)
	return err == nil && pgrp > 0 && pgrp != s.cmd.Process.Pid
}
