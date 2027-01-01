// Package instance keeps milli to one running server per user. While it runs, the server
// holds an exclusive lock on milli.lock in the config folder and records its PID and port
// there, so a second server (from any milli binary) can say where the first one is.
// Linux drops the lock when the process exits, even on a crash, so it never goes stale.
//
// Others look without taking it (Running): a shared lock that fails means someone holds
// it. The tray icon uses the same scheme with its own file (AcquireNamed).
package instance

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"syscall"
	"time"

	"milli/internal/address"
	"milli/internal/settings"
)

const fileName = "milli.lock"

// Info describes the running server. Zero values mean it hasn't recorded them yet.
type Info struct {
	PID       int    `json:"pid"`
	Port      int    `json:"port"`
	Host      string `json:"host,omitempty"`
	PublicURL string `json:"publicURL,omitempty"`
	// Flags are the ones of the three above given as flags to `milli serve`, which
	// config.toml doesn't change.
	Flags Flags `json:"flags,omitzero"`
	// Started is when the server recorded this (Unix milliseconds): a restart in place
	// keeps the PID, not this.
	Started int64 `json:"started,omitempty"`
}

// Flags tells which parts of an address were given as flags.
type Flags struct {
	Port      bool `json:"port,omitempty"`
	Host      bool `json:"host,omitempty"`
	PublicURL bool `json:"publicURL,omitempty"`
}

// RunningError is returned by Acquire when another server holds the lock.
type RunningError struct{ Info Info }

func (e *RunningError) Error() string {
	if e.Info.PID > 0 {
		return fmt.Sprintf("already running (pid %d)", e.Info.PID)
	}
	return "already running"
}

// Lock is held by the running server until Release.
type Lock struct{ f *os.File }

// Acquire takes the server's lock in dir, or returns a *RunningError when another server
// has it.
func Acquire(dir string) (*Lock, error) { return AcquireNamed(dir, fileName) }

// AcquireNamed is Acquire for another single-instance process, with its own lock file
// (e.g. the tray icon's).
func AcquireNamed(dir, name string) (*Lock, error) {
	path := filepath.Join(dir, name)
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		return nil, fmt.Errorf("open %s: %w", path, err)
	}
	if err := lockExclusive(f); err != nil {
		defer f.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) {
			return nil, &RunningError{Info: readInfo(f)}
		}
		return nil, fmt.Errorf("lock %s: %w", path, err)
	}
	return &Lock{f: f}, nil
}

// lockExclusive takes f's lock without waiting for a holder. Someone merely looking
// (Running holds a shared lock for an instant, e.g. the tray checking every few seconds)
// is waited out: only a lock still held after a moment means another server.
func lockExclusive(f *os.File) error {
	var err error
	for range 10 {
		err = syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
		if !errors.Is(err, syscall.EWOULDBLOCK) {
			return err
		}
		time.Sleep(20 * time.Millisecond)
	}
	return err
}

// Record writes this process's PID and address into the lock file (info.PID and
// info.Started are filled in).
func (l *Lock) Record(info Info) error {
	info.PID = os.Getpid()
	info.Started = time.Now().UnixMilli()
	data, err := json.Marshal(info)
	if err != nil {
		return err
	}
	if err := l.f.Truncate(0); err != nil {
		return err
	}
	_, err = l.f.WriteAt(append(data, '\n'), 0)
	return err
}

// Release lets another server start. The file stays; its contents only count while locked.
func (l *Lock) Release() {
	_ = l.f.Truncate(0)
	_ = l.f.Close()
}

// Running reports whether a server holds the lock in dir, and what it recorded.
func Running(dir string) (Info, bool) {
	f, err := os.Open(filepath.Join(dir, fileName))
	if err != nil {
		return Info{}, false
	}
	defer f.Close()
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_SH|syscall.LOCK_NB); err == nil {
		_ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
		return Info{}, false // nobody holds it
	}
	return readInfo(f), true
}

// readInfo reads what the holder recorded (zero values when it hasn't yet).
func readInfo(f *os.File) Info {
	var info Info
	data, _ := io.ReadAll(io.NewSectionReader(f, 0, 4096)) // a long public URL fits
	_ = json.Unmarshal(data, &info)
	return info
}

// Address is where this user's Milli listens and how to reach it.
type Address struct {
	Host    string
	Port    int
	Public  *url.URL // the public URL, when Milli sits behind a domain or proxy
	Running bool
}

// Where returns the running Milli's address, else the one config.toml gives (where it
// would listen when started).
func Where(dir string, cfg settings.Config) Address {
	a := Address{Host: cmp.Or(cfg.Host, address.DefaultHost), Port: cfg.Port}
	a.Public, _ = address.ParsePublicURL(cfg.PublicURL)
	if info, ok := Running(dir); ok {
		a.Running = true
		if info.Port != 0 { // where it really runs (it may have been started with flags)
			a.Host, a.Port = cmp.Or(info.Host, address.DefaultHost), info.Port
			a.Public, _ = address.ParsePublicURL(info.PublicURL)
		}
	}
	return a
}

// Links are the links to open the editor at a (see address.Links).
func (a Address) Links() []string {
	return address.Links(a.Host, a.Port, a.Public)
}
