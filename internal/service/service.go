// Package service runs milli as a per-user background service: a systemd user unit
// (~/.config/systemd/user/milli.service) controlled with `systemctl --user`.
package service

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"milli/internal/fsutil"
)

// Actions are what `milli service` can do: install (Install) and the rest (Control).
var Actions = []string{"install", "uninstall", "start", "stop", "restart"}

const unitName = "milli.service"

// Executable is the milli executable that is running, symlinks resolved: what the unit
// (and the tray's autostart entry) start.
func Executable() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", fmt.Errorf("find the milli executable: %w", err)
	}
	if real, err := filepath.EvalSymlinks(exe); err == nil {
		exe = real
	}
	return exe, nil
}

// unitPath is where the user unit lives: $XDG_CONFIG_HOME/systemd/user/milli.service.
func unitPath() (string, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", fmt.Errorf("find the config folder: %w", err)
	}
	return filepath.Join(dir, "systemd", "user", unitName), nil
}

// Unit returns the unit file for the milli executable at exe. PATH is recorded so the
// service finds the same compilers as the shell it was installed from (systemd gives
// services a minimal PATH).
//
// Delegate=yes lets Milli manage the service's cgroup, so each run gets a cgroup of its
// own (exact memory limits, see internal/process). KillMode=mixed sends the stop signal to
// Milli alone, so it stops runs and terminals itself before systemd ends what's left.
//
// ConditionFileIsExecutable skips the start, without a failure, once Milli is removed: a
// package can't remove a unit in the user's home. Its value is never quoted.
func Unit(exe, path string) string {
	var b strings.Builder
	b.WriteString("[Unit]\n")
	b.WriteString("Description=Milli (code editor and runner on localhost)\n")
	fmt.Fprintf(&b, "ConditionFileIsExecutable=%s\n\n", strings.ReplaceAll(exe, "%", "%%"))
	b.WriteString("[Service]\n")
	fmt.Fprintf(&b, "ExecStart=%s serve\n", strings.ReplaceAll(quote(exe), "$", "$$"))
	if path != "" {
		fmt.Fprintf(&b, "Environment=%s\n", quote("PATH="+path))
	}
	b.WriteString("Restart=on-failure\n")
	b.WriteString("Delegate=yes\n")
	b.WriteString("KillMode=mixed\n\n")
	b.WriteString("[Install]\n")
	b.WriteString("WantedBy=default.target\n")
	return b.String()
}

// quote writes a value for a unit file: "%" (which starts a systemd specifier) doubled,
// and the whole quoted when it has spaces or quotes. ExecStart also needs "$" doubled.
func quote(s string) string {
	s = strings.ReplaceAll(s, "%", "%%")
	if !strings.ContainsAny(s, " \t\"\\") {
		return s
	}
	return `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(s) + `"`
}

var errNoSystemd = errors.New("systemctl not found: `milli service` needs systemd (run `milli serve` yourself instead)")

func systemctl(args ...string) error {
	if _, err := exec.LookPath("systemctl"); err != nil {
		return errNoSystemd
	}
	out, err := exec.Command("systemctl", append([]string{"--user"}, args...)...).CombinedOutput()
	if err != nil {
		msg := strings.TrimSpace(string(out))
		if msg == "" {
			msg = err.Error()
		}
		return fmt.Errorf("systemctl --user %s: %s", strings.Join(args, " "), msg)
	}
	return nil
}

// Control performs a service action other than install (Install).
func Control(action string) error {
	switch action {
	case "uninstall":
		return uninstall()
	case "start", "stop", "restart":
		if _, err := installedUnit(); err != nil {
			return err
		}
		return systemctl(action, unitName)
	default:
		return fmt.Errorf("unknown service action %q", action)
	}
}

// Install sets the service up, to start at login. replaced are the lines changed by hand in
// a unit installed before that it replaced.
func Install() (replaced []string, err error) {
	if _, err := exec.LookPath("systemctl"); err != nil {
		return nil, errNoSystemd // before writing a unit nothing would read
	}
	exe, err := Executable()
	if err != nil {
		return nil, err
	}
	path, err := unitPath()
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, fmt.Errorf("create %s: %w", filepath.Dir(path), err)
	}
	unit := Unit(exe, os.Getenv("PATH"))
	// Installed before: lines of your own in it go to a drop-in, not lost.
	if old, err := os.ReadFile(path); err == nil {
		if _, kept := refreshed(string(old), exe); len(kept) > 0 {
			if err := keep(path, kept); err != nil {
				return nil, err
			}
		}
		replaced = changedLines(string(old), unit)
	}
	if err := fsutil.WriteThrough(path, []byte(unit), 0o644); err != nil {
		return nil, fmt.Errorf("write %s: %w", path, err)
	}
	if err := systemctl("daemon-reload"); err != nil {
		return replaced, err
	}
	return replaced, systemctl("enable", unitName) // starts with the user session from now on
}

func uninstall() error {
	path, err := installedUnit()
	if err != nil {
		return err
	}
	_ = systemctl("disable", "--now", unitName) // stopped and disabled; ignore if already
	if err := os.Remove(path); err != nil {
		return fmt.Errorf("remove %s: %w", path, err)
	}
	return systemctl("daemon-reload")
}

// installedUnit returns the unit's path, or an error when it isn't installed.
func installedUnit() (string, error) {
	path, err := unitPath()
	if err != nil {
		return "", err
	}
	if _, err := os.Stat(path); err != nil {
		return "", errors.New("the milli service is not installed (run `milli service install`)")
	}
	return path, nil
}

// State is the service's state.
type State string

const (
	NotInstalled State = "not installed"
	Running      State = "running"
	Stopped      State = "stopped" // installed, not running (or failed)
	Starting     State = "starting"
	Stopping     State = "stopping"
	Unknown      State = "unknown" // installed, but systemd can't be asked
)

// Installed reports whether the unit is installed (whatever it's doing).
func (s State) Installed() bool { return s != NotInstalled }

// Active reports whether the service runs, or is on its way up or down.
func (s State) Active() bool { return s == Running || s == Starting || s == Stopping }

// Status tells whether the service is installed and running.
func Status() State {
	if _, err := installedUnit(); err != nil {
		return NotInstalled
	}
	if _, err := exec.LookPath("systemctl"); err != nil {
		return Unknown
	}
	// is-active exits non-zero for anything but "active"; its output says which.
	out, _ := exec.Command("systemctl", "--user", "is-active", unitName).Output()
	return parseActive(strings.TrimSpace(string(out)))
}

// parseActive maps `systemctl is-active` output to a State.
func parseActive(s string) State {
	switch s {
	case "active", "reloading", "refreshing":
		return Running
	case "inactive", "failed":
		return Stopped
	case "activating":
		return Starting
	case "deactivating":
		return Stopping
	default:
		return Unknown
	}
}
