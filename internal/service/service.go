// Package service runs milli as a per-user background service: a systemd user unit
// (~/.config/systemd/user/milli.service) controlled with `systemctl --user`.
package service

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
)

// Actions accepted by Control.
var Actions = []string{"install", "uninstall", "start", "stop", "restart"}

const unitName = "milli.service"

// ServeFunc runs the server until ctx is cancelled.
type ServeFunc func(ctx context.Context) error

// Run runs serve until Ctrl+C or SIGTERM (which is how systemd stops the service).
func Run(serve ServeFunc) error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return serve(ctx)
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
func Unit(exe, path string) string {
	var b strings.Builder
	b.WriteString("[Unit]\n")
	b.WriteString("Description=Milli editor (code editor and runner on localhost)\n\n")
	b.WriteString("[Service]\n")
	fmt.Fprintf(&b, "ExecStart=%s serve\n", quote(exe))
	if path != "" {
		fmt.Fprintf(&b, "Environment=%s\n", quote("PATH="+path))
	}
	b.WriteString("Restart=on-failure\n\n")
	b.WriteString("[Install]\n")
	b.WriteString("WantedBy=default.target\n")
	return b.String()
}

// quote quotes a systemd unit value when it contains spaces or quotes.
func quote(s string) string {
	if !strings.ContainsAny(s, " \t\"\\") {
		return s
	}
	return `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(s) + `"`
}

func systemctl(args ...string) error {
	if _, err := exec.LookPath("systemctl"); err != nil {
		return errors.New("systemctl not found: `milli service` needs systemd (run `milli serve` yourself instead)")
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

// Control performs a service action (install, uninstall, start, stop, restart).
func Control(action string) error {
	switch action {
	case "install":
		return install()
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

func install() error {
	exe, err := os.Executable()
	if err != nil {
		return fmt.Errorf("find the milli executable: %w", err)
	}
	if real, err := filepath.EvalSymlinks(exe); err == nil {
		exe = real
	}
	path, err := unitPath()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return fmt.Errorf("create %s: %w", filepath.Dir(path), err)
	}
	if err := os.WriteFile(path, []byte(Unit(exe, os.Getenv("PATH"))), 0o644); err != nil {
		return fmt.Errorf("write %s: %w", path, err)
	}
	if err := systemctl("daemon-reload"); err != nil {
		return err
	}
	return systemctl("enable", unitName) // starts with the user session from now on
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

// Status describes whether the service is installed and running.
func Status() (string, error) {
	if _, err := installedUnit(); err != nil {
		return "not installed", nil
	}
	if _, err := exec.LookPath("systemctl"); err != nil {
		return "unknown (systemctl not found)", nil
	}
	// is-active exits non-zero for anything but "active"; its output says which.
	out, _ := exec.Command("systemctl", "--user", "is-active", unitName).Output()
	switch state := strings.TrimSpace(string(out)); state {
	case "active":
		return "running", nil
	case "inactive", "failed":
		return "stopped", nil
	case "":
		return "unknown", nil
	default:
		return state, nil
	}
}
