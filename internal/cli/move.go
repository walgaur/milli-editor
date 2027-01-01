package cli

import (
	"cmp"
	"errors"
	"fmt"
	"io"
	"net"
	"strings"
	"syscall"

	"milli/internal/address"
	"milli/internal/instance"
	"milli/internal/settings"
)

// Changing where Milli listens (`milli config set`, `milli setup`) restarts a running one,
// which stops every program in it. So first: can it listen there at all (canMove), and
// would a restart change anything (useConfig)?

// nextAddress is where a running Milli (info) listens once it restarted with cfg: the flags
// it was started with still decide. ignored are those that differ from cfg.
func nextAddress(info instance.Info, cfg settings.Config) (next instance.Info, ignored []string) {
	next = info
	next.Host = cmp.Or(info.Host, address.DefaultHost)
	host := cmp.Or(cfg.Host, address.DefaultHost)
	switch {
	case !info.Flags.Port:
		next.Port = cfg.Port
	case info.Port != cfg.Port:
		ignored = append(ignored, fmt.Sprintf("--port %d", info.Port))
	}
	switch {
	case !info.Flags.Host:
		next.Host = host
	case next.Host != host:
		ignored = append(ignored, "--host "+next.Host)
	}
	switch {
	case !info.Flags.PublicURL:
		next.PublicURL = cfg.PublicURL
	case info.PublicURL != cfg.PublicURL:
		ignored = append(ignored, "--public-url "+info.PublicURL)
	}
	return next, ignored
}

// canMove reports why the running Milli, if any, couldn't listen where cfg says. With none
// running there's nothing to lose: `milli serve` says so when it starts.
func canMove(dir string, cfg settings.Config) error {
	info, running := instance.Running(dir)
	if !running || info.Port == 0 { // none, or just starting
		return nil
	}
	next, _ := nextAddress(info, cfg)
	host := cmp.Or(info.Host, address.DefaultHost)
	if next.Host == host && next.Port == info.Port {
		return nil
	}
	lns, err := address.Listen(next.Host, next.Port)
	if err == nil {
		lns.Close()
		return nil
	}
	if busy, ok := errors.AsType[*address.PortInUseError](err); ok {
		if next.Port == info.Port && ownSocket(host, busy.Addr) {
			return nil // it's Milli itself, which lets go of it to restart
		}
		free := ""
		if p := address.FreePort(next.Host, next.Port); p != 0 {
			free = fmt.Sprintf(" Port %d is free.", p)
		}
		return fmt.Errorf("port %d is already in use by another program, at %s.%s", next.Port, busy.Addr, free)
	}
	if errors.Is(err, address.ErrNotLocalAddress) {
		return fmt.Errorf("can't listen on %s: %w.\n"+
			"To accept connections on every address (e.g. a cloud server's public IP), use 0.0.0.0", next.Host, address.ErrNotLocalAddress)
	}
	if errors.Is(err, syscall.EACCES) {
		return fmt.Errorf("port %d is for administrators only: choose one from 1024 up", next.Port)
	}
	return err
}

// ownSocket reports whether a Milli listening on host is what has busy, an address with
// Milli's own port.
func ownSocket(host, busy string) bool {
	busyHost, _, _ := net.SplitHostPort(busy)
	own, other := net.ParseIP(strings.Trim(host, "[]")), net.ParseIP(busyHost)
	if own == nil || other == nil { // a name: can't tell
		return true
	}
	// Every address overlaps 0.0.0.0. Milli's localhost is both 127.0.0.1 and ::1.
	return own.Equal(other) || own.IsUnspecified() || other.IsUnspecified() || own.IsLoopback() && other.IsLoopback()
}

// useConfig makes the running Milli, if any, use cfg, just saved: it restarts, unless the
// flags it was started with make that change nothing.
func useConfig(dir string, cfg settings.Config, w io.Writer) {
	info, running := instance.Running(dir)
	if running && info.Port != 0 {
		next, ignored := nextAddress(info, cfg)
		if len(ignored) > 0 {
			fmt.Fprintf(w, "Milli was started with %s, which decides until you start it without.\n", strings.Join(ignored, " "))
		}
		if next.Host == cmp.Or(info.Host, address.DefaultHost) && next.Port == info.Port && next.PublicURL == info.PublicURL {
			return
		}
	}
	restartRunning(dir, w)
}
