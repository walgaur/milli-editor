package terminal

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/creack/pty"

	"milli/internal/api"
	"milli/internal/testenv"
)

func shell(t *testing.T) []string {
	t.Helper()
	sh, err := exec.LookPath("bash")
	if err != nil {
		testenv.Need(t, "bash", "bash not installed")
	}
	// No rc files: a plain, predictable prompt.
	return []string{sh, "--norc", "--noprofile"}
}

func startShell(t *testing.T, m *Manager) *Session {
	t.Helper()
	env := append(os.Environ(), "PS1=$ ", "TERM=xterm-256color")
	s, err := m.Start(Spec{Shell: shell(t), Dir: t.TempDir(), Env: env, Cols: 80, Rows: 24})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	return s
}

// page is a test page connected to a terminal.
type page struct {
	t    *testing.T
	conn *websocket.Conn
	mu   sync.Mutex
	out  bytes.Buffer
	ctrl []map[string]any
	ack  atomic.Bool
	done chan struct{}
	code websocket.StatusCode
}

func connect(t *testing.T, s *Session, client string, ack bool) *page {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		s.Serve(r.Context(), conn, client)
	}))
	t.Cleanup(srv.Close)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	t.Cleanup(cancel)
	conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	conn.SetReadLimit(4 << 20)
	p := &page{t: t, conn: conn, done: make(chan struct{})}
	p.ack.Store(ack)
	go func() {
		defer close(p.done)
		for {
			typ, data, err := conn.Read(ctx)
			if err != nil {
				p.mu.Lock()
				p.code = websocket.CloseStatus(err)
				p.mu.Unlock()
				return
			}
			p.mu.Lock()
			if typ == websocket.MessageBinary {
				p.out.Write(data)
			} else {
				var m map[string]any
				_ = json.Unmarshal(data, &m)
				p.ctrl = append(p.ctrl, m)
			}
			p.mu.Unlock()
			if typ == websocket.MessageBinary && p.ack.Load() {
				msg, _ := json.Marshal(map[string]any{"type": "ack", "bytes": len(data)})
				_ = conn.Write(ctx, websocket.MessageText, msg)
			}
		}
	}()
	return p
}

func (p *page) send(text string) {
	if err := p.conn.Write(context.Background(), websocket.MessageBinary, []byte(text)); err != nil {
		p.t.Fatal(err)
	}
}

func (p *page) waitFor(what string, ok func(out string, ctrl []map[string]any) bool) {
	p.t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		p.mu.Lock()
		good := ok(p.out.String(), p.ctrl)
		p.mu.Unlock()
		if good {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.t.Fatalf("waiting for %s; output %q, control %v", what, tail(p.out.String()), p.ctrl)
}

func tail(s string) string {
	if len(s) > 400 {
		return "…" + s[len(s)-400:]
	}
	return s
}

func outputHas(s string) func(string, []map[string]any) bool {
	return func(out string, _ []map[string]any) bool { return strings.Contains(out, s) }
}

func TestTypeAndSeeOutput(t *testing.T) {
	m := NewManager(nil)
	s := startShell(t, m)
	p := connect(t, s, "page-1", true)
	p.send("echo hello $((6*7))\r")
	p.waitFor("the echo", outputHas("hello 42"))

	// The size reaches the program.
	if err := p.conn.Write(context.Background(), websocket.MessageText, []byte(`{"type":"resize","cols":123,"rows":45}`)); err != nil {
		t.Fatal(err)
	}
	time.Sleep(100 * time.Millisecond)
	p.send("stty size\r")
	p.waitFor("the new size", outputHas("45 123"))

	if got := m.List(); len(got) != 1 || got[0].ID != s.ID {
		t.Fatalf("list = %+v", got)
	}
}

// What runs and where: "sleep" while it runs, the folder after cd.
func TestInfo(t *testing.T) {
	m := NewManager(nil)
	s := startShell(t, m)
	p := connect(t, s, "page-1", true)
	dir := t.TempDir()
	p.send("cd " + dir + " && echo moved\r")
	p.waitFor("the folder", func(out string, ctrl []map[string]any) bool {
		for _, c := range ctrl {
			if c["type"] == "info" && c["cwd"] == dir {
				return true
			}
		}
		return false
	})
	p.send("sleep 3\r")
	p.waitFor("the title", func(out string, ctrl []map[string]any) bool {
		for _, c := range ctrl {
			if c["type"] == "info" && c["title"] == "sleep" {
				return true
			}
		}
		return false
	})
}

// A page that comes back (a reload) sees what was there; the old connection is closed.
func TestReattachReplays(t *testing.T) {
	m := NewManager(nil)
	s := startShell(t, m)
	p1 := connect(t, s, "page-1", true)
	p1.send("echo before-reload\r")
	p1.waitFor("the echo", outputHas("before-reload"))

	p2 := connect(t, s, "page-2", true)
	p2.waitFor("the replay", outputHas("before-reload"))
	<-p1.done
	if p1.code != api.TerminalTaken {
		t.Errorf("first page closed with %v, want %v", p1.code, api.TerminalTaken)
	}
	p2.send("echo after\r")
	p2.waitFor("live output", outputHas("after"))

	m.Detach("page-2")
	<-p2.done
	if p2.code != api.TerminalTaken {
		t.Errorf("detached page closed with %v", p2.code)
	}
}

// A page that doesn't keep up (no acks) pauses the program instead of being flooded.
func TestFlowControl(t *testing.T) {
	m := NewManager(nil)
	s := startShell(t, m)
	p := connect(t, s, "page-1", false)
	p.send("yes\r")
	p.waitFor("output up to the limit", func(out string, _ []map[string]any) bool { return len(out) >= highWater })
	time.Sleep(500 * time.Millisecond) // it would keep coming here without flow control
	p.mu.Lock()
	got := p.out.Len()
	p.mu.Unlock()
	if got > highWater+maxFrame+readSize {
		t.Errorf("sent %d bytes without acks, want at most about %d", got, highWater)
	}
	// Acked: it carries on.
	p.ack.Store(true)
	msg, _ := json.Marshal(map[string]any{"type": "ack", "bytes": got})
	_ = p.conn.Write(context.Background(), websocket.MessageText, msg)
	p.waitFor("more output after the ack", func(out string, _ []map[string]any) bool { return len(out) > got+highWater/2 })
	p.send("\x03") // ^C stops yes
}

// A large paste into a program that doesn't read its input (yes) waits; the program's output
// goes on, as the page still says what it has shown.
func TestPasteIntoABusyProgram(t *testing.T) {
	m := NewManager(nil)
	s := startShell(t, m)
	p := connect(t, s, "page-1", true)
	p.send("yes\r")
	p.waitFor("yes", outputHas("y\r\ny\r\ny\r\n"))
	p.send(strings.Repeat("a pasted line\r", 5000))
	p.mu.Lock()
	before := p.out.Len()
	p.mu.Unlock()
	p.waitFor("the output to go on", func(out string, _ []map[string]any) bool { return len(out) > before+4*highWater })
}

// A large paste into a program that reads it arrives whole, in order.
func TestLargePasteArrives(t *testing.T) {
	m := NewManager(nil)
	s := startShell(t, m)
	p := connect(t, s, "page-1", true)
	file := filepath.Join(t.TempDir(), "pasted")
	p.send("stty -echo; echo ready; cat > " + file + "\r")
	p.waitFor("cat", outputHas("ready\r\n"))
	time.Sleep(200 * time.Millisecond)
	var want strings.Builder
	for i := range 200_000 {
		fmt.Fprintf(&want, "line %d\n", i)
	}
	for text := strings.ReplaceAll(want.String(), "\n", "\r"); text != ""; {
		n := min(len(text), 64<<10)
		p.send(text[:n])
		text = text[n:]
	}
	p.send("\x04stty echo; echo fin''ished\r")
	p.waitFor("the end", outputHas("finished"))
	if got, _ := os.ReadFile(file); string(got) != want.String() {
		t.Fatalf("%d bytes arrived of %d", len(got), want.Len())
	}
}

func TestExitAndClose(t *testing.T) {
	m := NewManager(nil)
	s := startShell(t, m)
	p := connect(t, s, "page-1", true)
	p.send("exit 3\r")
	p.waitFor("the exit message", func(_ string, ctrl []map[string]any) bool {
		for _, c := range ctrl {
			if c["type"] == "exit" && c["code"] == float64(3) {
				return true
			}
		}
		return false
	})
	select {
	case <-s.done:
	case <-time.After(5 * time.Second):
		t.Fatal("not done")
	}
	time.Sleep(50 * time.Millisecond)
	if len(m.List()) != 0 {
		t.Error("an ended terminal is removed")
	}

	// Close: the shell and what runs in it end.
	s2 := startShell(t, m)
	p2 := connect(t, s2, "page-1", true)
	p2.send("sleep 60\r")
	time.Sleep(300 * time.Millisecond)
	m.Close(s2.ID)
	select {
	case <-s2.done:
	case <-time.After(5 * time.Second):
		t.Fatal("close didn't end the terminal")
	}
}

func TestLimitAndShutdown(t *testing.T) {
	m := NewManager(nil)
	for range MaxTerminals {
		startShell(t, m)
	}
	if _, err := m.Start(Spec{Shell: shell(t), Dir: t.TempDir(), Cols: 80, Rows: 24}); err != ErrTooMany {
		t.Fatalf("over the limit: %v", err)
	}
	m.Shutdown()
	deadline := time.Now().Add(5 * time.Second)
	for len(m.List()) > 0 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if n := len(m.List()); n != 0 {
		t.Fatalf("%d still running after shutdown", n)
	}
	if _, err := m.Start(Spec{Shell: shell(t), Dir: t.TempDir()}); err == nil {
		t.Fatal("started after shutdown")
	}
}

func TestHistoryKeepsTheEnd(t *testing.T) {
	s := &Session{}
	line := bytes.Repeat([]byte("x"), 99)
	line = append(line, '\n')
	for range (historyBytes / 100) + 500 {
		s.remember(line)
	}
	s.remember([]byte("the end"))
	got := s.replay()
	if len(got) > historyBytes || !bytes.HasSuffix(got, []byte("the end")) || got[0] != 'x' || bytes.Count(got[:100], []byte("\n")) != 1 {
		t.Fatalf("replay: %d bytes, starts %q", len(got), got[:20])
	}
	if len(s.history) > 2*historyBytes {
		t.Fatalf("history grew to %d bytes", len(s.history))
	}
}

// A shell that ends as soon as it starts (a wrong shell setting) is an error that says what
// the shell said, and isn't listed as a terminal.
func TestShellThatEndsAtOnce(t *testing.T) {
	m := NewManager(nil)
	sh, err := exec.LookPath("true")
	if err != nil {
		testenv.Need(t, "true", "no true")
	}
	for _, c := range []struct {
		shell []string
		want  string
	}{
		{[]string{sh}, "true ended as soon as it started (Settings → Terminal)"},
		{[]string{shell(t)[0], "--no-such-option"}, "--no-such-option: invalid option (Settings → Terminal)"},
	} {
		for range 10 {
			_, err := m.Start(Spec{Shell: c.shell, Dir: t.TempDir(), Cols: 80, Rows: 24})
			if !errors.Is(err, ErrEnded) || !strings.HasSuffix(err.Error(), c.want) {
				t.Fatalf("%v: %v", c.shell, err)
			}
		}
	}
	if got := m.List(); len(got) != 0 {
		t.Fatalf("listed: %+v", got)
	}
}

func TestFirstLine(t *testing.T) {
	for out, want := range map[string]string{
		"":                                      "",
		"\r\n  \r\nno sessions\r\nmore\r\n":     "no sessions",
		"\x1b[1;31merror:\x1b[0m bad\tflag\r\n": "error: bad flag",
		"\x1b]0;title\x07\x1b[?2004hoops":       "oops",
		"caf\xc3\xa9 \xff!":                     "café !",
		strings.Repeat("é", 500):                strings.Repeat("é", 200) + "…",
	} {
		if got := firstLine([]byte(out)); got != want {
			t.Errorf("firstLine(%q) = %q, want %q", out, got, want)
		}
	}
}

// Shutdown ends jobs that ignore the hang-up too (nohup), not just the shell.
func TestShutdownKillsNohupJobs(t *testing.T) {
	m := NewManager(nil)
	s := startShell(t, m)
	pidFile := filepath.Join(t.TempDir(), "pid")
	p := connect(t, s, "c1", true)
	p.send("nohup sleep 300 >/dev/null 2>&1 & echo $! > " + pidFile + "\r")
	var pid int
	for range 100 {
		if data, _ := os.ReadFile(pidFile); len(data) > 1 {
			pid, _ = strconv.Atoi(strings.TrimSpace(string(data)))
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if pid == 0 {
		t.Fatal("the job didn't start")
	}
	m.Shutdown()
	for range 100 {
		if err := syscall.Kill(pid, 0); err != nil {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("the nohup job (pid %d) outlived the shutdown", pid)
}

// Several shells that ignore the hang-up are waited for once, together.
func TestShutdownWaitsOnce(t *testing.T) {
	m := NewManager(nil)
	for i := range 2 {
		p := connect(t, startShell(t, m), "c"+strconv.Itoa(i), true)
		p.send("trap '' HUP; echo rea''dy; while :; do sleep 0.1; done\r")
		p.waitFor("the loop", outputHas("ready"))
	}
	start := time.Now()
	m.Shutdown()
	if took := time.Since(start); took > shutdownWait+time.Second {
		t.Fatalf("shutdown took %v", took)
	}
}

func TestShellDirEnv(t *testing.T) {
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "sub"), 0o755); err != nil {
		t.Fatal(err)
	}
	for cwd, want := range map[string]string{"": root, "sub": filepath.Join(root, "sub"), "missing": root, root: root} {
		if got := Dir(cwd, root); got != want {
			t.Errorf("Dir(%q) = %q, want %q", cwd, got, want)
		}
	}
	if _, err := Shell("no-such-shell-here"); err == nil {
		t.Error("a missing shell was accepted")
	}
	env := strings.Join(Env([]string{"TERM=dumb", "COLUMNS=80", "HOME=/h"}), " ")
	if !strings.Contains(env, "TERM=xterm-256color") || strings.Contains(env, "TERM=dumb") || strings.Contains(env, "COLUMNS") || !strings.Contains(env, "HOME=/h") {
		t.Errorf("Env = %s", env)
	}
}

// A terminal is busy while a program runs in its foreground, not while its shell waits.
func TestBusy(t *testing.T) {
	m := NewManager(nil)
	s := startShell(t, m)
	p := connect(t, s, "page-1", true)
	busy := func(want int) {
		t.Helper()
		deadline := time.Now().Add(10 * time.Second)
		for m.Busy() != want {
			if time.Now().After(deadline) {
				t.Fatalf("busy = %d, want %d", m.Busy(), want)
			}
			time.Sleep(50 * time.Millisecond)
		}
	}
	busy(0)
	p.send("sleep 30\r")
	busy(1)
	p.send("\x03") // Ctrl+C
	busy(0)
}

// A shell gets Milli's environment for a terminal: without systemd's or Milli's own
// variables (as the service), keeping the user's own.
func TestEnv(t *testing.T) {
	got := Env([]string{"PATH=/usr/bin", "JOURNAL_STREAM=8:1", "INVOCATION_ID=x", "MILLI_LOG=debug", "TERM=dumb", "FORCE_COLOR=1"})
	for _, gone := range []string{"JOURNAL_STREAM=8:1", "INVOCATION_ID=x", "MILLI_LOG=debug", "TERM=dumb"} {
		if slices.Contains(got, gone) {
			t.Errorf("%s kept", gone)
		}
	}
	for _, kept := range []string{"PATH=/usr/bin", "FORCE_COLOR=1", "TERM=xterm-256color"} {
		if !slices.Contains(got, kept) {
			t.Errorf("%s missing: %v", kept, got)
		}
	}
}

// A page that attaches after the output that set the modes left the replay (a reload while
// htop runs) still gets them, and its size makes the full-screen program draw itself again.
func TestReattachRestoresModes(t *testing.T) {
	m := NewManager(nil)
	s := startShell(t, m)
	p := connect(t, s, "page-1", true)
	p.send("sh -c 'trap \"echo REDRAWN\" WINCH; printf \"\\033[?1049h\\033[?1000h\"; yes | head -c 2500000; echo FLOODED; while :; do sleep 0.05; done'\r")
	// On a line of its own: the shell's echo of the command has the word too.
	p.waitFor("the flood", func(out string, _ []map[string]any) bool { return strings.Contains(out, "\nFLOODED\r") })
	if strings.Contains(string(s.replay()), "\x1b[?1049h") {
		t.Fatal("the switch is still in the replay: the flood was too small")
	}

	again := connect(t, s, "page-2", true)
	again.waitFor("the modes after the replay", func(out string, _ []map[string]any) bool {
		end := out[max(0, len(out)-300):]
		return strings.Contains(end, "\x1b[?1049h") && strings.Contains(end, "\x1b[?1000h")
	})
	resize, _ := json.Marshal(map[string]any{"type": "resize", "cols": 80, "rows": 24})
	if err := again.conn.Write(context.Background(), websocket.MessageText, resize); err != nil {
		t.Fatal(err)
	}
	again.waitFor("the program to draw again", func(out string, _ []map[string]any) bool {
		return strings.Count(out, "REDRAWN") >= 1
	})
}

// Only a page that gets output some page was already sent is told so ("again"): it doesn't
// answer the questions in it once more (cursor position, colours), which the shell would
// take for typing. The first page must answer: a shell may ask as it starts.
func TestReattachSaysAgain(t *testing.T) {
	m := NewManager(nil)
	s := startShell(t, m)
	again := func(p *page) (said bool) {
		p.waitFor("the first info and the replay", func(out string, ctrl []map[string]any) bool {
			if len(ctrl) > 0 {
				said, _ = ctrl[0]["again"].(bool)
			}
			return len(ctrl) > 0 && out != ""
		})
		return said
	}
	if again(connect(t, s, "page-1", true)) {
		t.Error("the first page is told it's a repeat")
	}
	for range 2 {
		if !again(connect(t, s, "page-1", true)) {
			t.Error("a page that attached again isn't told")
		}
	}
}

// Output that ends inside an escape sequence: the rest of the sequence comes right after
// its start, not after the modes.
func TestReattachInsideASequence(t *testing.T) {
	m := NewManager(nil)
	s := startShell(t, m)
	s.mu.Lock()
	for _, b := range []string{"abc\x1b[1mdef", "\x1b[38;2;10"} {
		s.remember([]byte(b))
		s.modes.scan([]byte(b))
	}
	s.mu.Unlock()
	a, replay, _ := s.attach("page-1")
	defer s.release(a)
	if got := string(replay); !strings.HasSuffix(got, "\x1b[38;2;10") || strings.Count(got, "\x1b[38;2;10") != 1 || !strings.Contains(got, "def\x1b[?1l") {
		t.Errorf("replay = %q", got)
	}
}

// A new size that comes while a full-screen program is made to draw itself again stays.
func TestRedrawKeepsTheLatestSize(t *testing.T) {
	m := NewManager(nil)
	s := startShell(t, m)
	go s.redraw()
	time.Sleep(redrawDelay / 3)
	if err := s.resize(160, 48); err != nil {
		t.Fatal(err)
	}
	time.Sleep(2 * redrawDelay)
	if rows, cols, err := pty.Getsize(s.pty); err != nil || rows != 48 || cols != 160 {
		t.Errorf("size = %d rows, %d columns, %v; want 48, 160", rows, cols, err)
	}
}

// A page that shows nothing of the output for silentFor (its computer sleeps) is
// disconnected, and the program goes on. Not as "taken": the page connects again.
func TestSilentPageDoesntHoldTheProgram(t *testing.T) {
	old := silentFor
	t.Cleanup(func() { silentFor = old }) // last: once the shell has ended
	silentFor = 300 * time.Millisecond
	m := NewManager(nil)
	s := startShell(t, m)
	p := connect(t, s, "page-1", false)
	p.send("seq 1 1000000; echo all-\"done\"\r")
	<-p.done
	if p.code != websocket.StatusTryAgainLater {
		t.Fatalf("closed with %v", p.code)
	}
	connect(t, s, "page-1", true).waitFor("the end of the output", outputHas("all-done"))
}
