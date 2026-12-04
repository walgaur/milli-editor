// Package instance keeps milli to one running server per user. While it runs, the server
// holds an exclusive lock on milli.lock in the config folder and records its PID and port
// there, so a second server (from any milli binary) can say where the first one is.
// Linux drops the lock when the process exits, even on a crash, so it never goes stale.
package instance

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"syscall"
)

const fileName = "milli.lock"

// Info describes the running server. Zero values mean it hasn't recorded them yet.
type Info struct {
	PID       int    `json:"pid"`
	Port      int    `json:"port"`
	Host      string `json:"host,omitempty"`
	PublicURL string `json:"publicURL,omitempty"`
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
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		defer f.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) {
			return nil, &RunningError{Info: readInfo(f)}
		}
		return nil, fmt.Errorf("lock %s: %w", path, err)
	}
	return &Lock{f: f}, nil
}

// Record writes this process's PID and address into the lock file (info.PID is filled in).
func (l *Lock) Record(info Info) error {
	info.PID = os.Getpid()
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

func readInfo(f *os.File) Info {
	var info Info
	buf := make([]byte, 256)
	n, _ := f.ReadAt(buf, 0)
	_ = json.Unmarshal(buf[:n], &info)
	return info
}
