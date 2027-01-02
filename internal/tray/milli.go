package tray

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"milli/internal/address"
	"milli/internal/api"
	"milli/internal/instance"
	"milli/internal/process"
	"milli/internal/service"
	"milli/internal/settings"
)

// Milli is the Controller for this user's Milli: it finds it through its lock file, asks
// its API with the access token, and starts and stops it (as the service when that's set
// up).
type Milli struct {
	store *settings.Store
	exe   string
	http  *http.Client
}

// NewMilli returns the Controller for the Milli whose settings are in store; exe is the
// milli executable, to start it with.
func NewMilli(store *settings.Store, exe string) *Milli {
	m := &Milli{store: store, exe: exe, http: &http.Client{Timeout: 3 * time.Second}}
	if info, ok := instance.Running(store.Dir()); ok {
		reapIfMine(info.PID)
	}
	return m
}

// reapIfMine waits, in the background, for a process that is this one's child. The tray
// restarted in place (a new version, the same process: update.Restart) still has the
// `milli serve` the old one started as its child, but nothing waits for it any more: when
// it exited it would stay a zombie.
func reapIfMine(pid int) {
	if pid <= 0 || parentOf(pid) != os.Getpid() {
		return
	}
	go func() {
		var ws syscall.WaitStatus
		_, _ = syscall.Wait4(pid, &ws, 0, nil)
	}()
}

// parentOf is a process's parent's id (0 if it can't be read).
func parentOf(pid int) int {
	st, _ := process.ReadStat(pid)
	return st.PPID
}

var _ Controller = (*Milli)(nil)

// where returns the running Milli's address and the token, or ok=false when it's stopped.
func (m *Milli) where() (addr instance.Address, token string, ok bool) {
	cfg, err := m.store.Config()
	if err != nil {
		return addr, "", false
	}
	addr = instance.Where(m.store.Dir(), cfg)
	if !addr.Running {
		return addr, "", false
	}
	token, err = m.store.Token()
	return addr, token, err == nil
}

// State reports whether Milli runs, its link, and the programs it's running.
func (m *Milli) State() State {
	addr, token, ok := m.where()
	if !ok {
		return State{}
	}
	// On this machine, localhost is the link to open (or the one address Milli listens on),
	// unless Milli sits behind a domain.
	link := address.LocalURL(addr.Host, addr.Port)
	if addr.Public != nil {
		link = addr.Links()[0]
	}
	return State{Running: true, Port: addr.Port, Link: link, Runs: m.runs(addr, token)}
}

// runs lists the programs running in Milli (none if it can't be asked).
func (m *Milli) runs(addr instance.Address, token string) []Program {
	var list api.RunList
	if err := m.call(addr, token, http.MethodGet, "/runs", &list); err != nil {
		return nil
	}
	out := make([]Program, 0, len(list.Runs))
	for _, r := range list.Runs {
		out = append(out, Program{
			ID:        r.ID,
			File:      r.File,
			Folder:    r.Folder,
			Compiling: r.Phase == api.PhaseCompiling,
			Started:   time.UnixMilli(r.StartedAt),
		})
	}
	return out
}

// StopRun stops one program, as the Stop button in the editor does. One that has just ended
// by itself is fine too.
func (m *Milli) StopRun(id string) error {
	addr, token, ok := m.where()
	if !ok {
		return errors.New("it isn't running")
	}
	err := m.call(addr, token, http.MethodPost, "/run/"+url.PathEscape(id)+"/stop", nil)
	if refused, ok := errors.AsType[*statusError](err); ok && refused.code == http.StatusNotFound {
		return nil
	}
	return err
}

// statusError is an answer of Milli's that isn't a success.
type statusError struct {
	code   int
	status string
}

func (e *statusError) Error() string { return "milli answered " + e.status }

// call calls the running Milli's API; out, when not nil, receives the JSON answer.
func (m *Milli) call(addr instance.Address, token, method, path string, out any) error {
	req, err := http.NewRequest(method, apiBase(addr)+api.Prefix+path, nil)
	if err != nil {
		return err
	}
	req.AddCookie(&http.Cookie{Name: api.TokenCookie, Value: token})
	res, err := m.http.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode >= 300 {
		return &statusError{res.StatusCode, res.Status}
	}
	if out == nil {
		return nil
	}
	return json.NewDecoder(res.Body).Decode(out)
}

// apiBase is where the tray reaches the running Milli's API from this machine: loopback,
// unless Milli listens on one specific address only (::1 included).
func apiBase(addr instance.Address) string {
	host := cmp.Or(address.LocalHost(addr.Host), "127.0.0.1")
	return "http://" + net.JoinHostPort(host, strconv.Itoa(addr.Port))
}

// Start uses the background service when it's set up, so Milli keeps running after the
// tray quits and starts again at login; otherwise it starts `milli serve` on its own,
// waits until it runs, and when it fails at once, says why.
func (m *Milli) Start() error {
	if l, err := m.store.Login(); err == nil && !l.SetUp() {
		return errors.New("Milli isn't set up yet: run `milli setup` in a terminal")
	}
	if st := service.Status(); st.Installed() && st != service.Unknown {
		return service.Control("start")
	}
	logPath, err := m.serveLogPath()
	if err != nil {
		return err
	}
	keepLastLog(logPath)
	logFile, err := os.OpenFile(logPath, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	cmd := exec.Command(m.exe, "serve")
	cmd.Stderr = logFile // its warnings, and why it stopped
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	err = cmd.Start()
	logFile.Close() // Milli has its own copy
	if err != nil {
		return err
	}
	exited := make(chan struct{})
	go func() {
		_ = cmd.Wait() // reaped whenever it ends
		close(exited)
	}()
	deadline := time.After(startWait)
	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-exited:
			return errors.New(serveError(logPath))
		case <-deadline:
			return nil // still starting: the tray keeps waiting, then says so
		case <-tick.C:
			if info, ok := instance.Running(m.store.Dir()); ok && info.PID == cmd.Process.Pid && info.Port != 0 {
				return nil
			}
		}
	}
}

// Stop stops the service if Milli runs as one, otherwise asks the running Milli to exit.
func (m *Milli) Stop() error {
	if service.Status().Active() {
		return service.Control("stop")
	}
	info, running := instance.Running(m.store.Dir())
	if !running || info.PID <= 0 {
		return nil
	}
	if err := syscall.Kill(info.PID, syscall.SIGTERM); err != nil {
		return fmt.Errorf("stop milli (pid %d): %w", info.PID, err)
	}
	return nil
}

// keepLastLog moves the last run's log aside (serve.log.1, replacing an older one): it may
// say why that run stopped. An empty one isn't kept.
func keepLastLog(path string) {
	if info, err := os.Stat(path); err == nil && info.Size() > 0 {
		_ = os.Rename(path, path+".1")
	}
}

// serveLogPath is where a Milli started by the tray writes its log: serve.log in the state
// folder, which is made again if it's gone.
func (m *Milli) serveLogPath() (string, error) {
	dir := m.store.StateDir()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	return filepath.Join(dir, "serve.log"), nil
}

// serveError is why a Milli that stopped at once stopped: the first line of its error
// ("milli: port 7070 is already in use…"), from its log.
func serveError(logPath string) string {
	f, err := os.Open(logPath)
	if err == nil {
		defer f.Close()
		if st, err := f.Stat(); err == nil && st.Size() > 64<<10 {
			_, _ = f.Seek(-64<<10, io.SeekEnd)
		}
		data, _ := io.ReadAll(f)
		lines := strings.Split(strings.TrimSpace(string(data)), "\n")
		for i, l := range lines {
			if msg, ok := strings.CutPrefix(l, "milli: "); ok {
				return msg
			}
			if i == len(lines)-1 && strings.TrimSpace(l) != "" {
				return l
			}
		}
	}
	return "Milli stopped as soon as it started"
}
