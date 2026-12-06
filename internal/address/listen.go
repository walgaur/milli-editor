package address

import (
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
	"syscall"
)

// ErrNotLocalAddress is returned by Listen when host isn't an address of this machine
// (a common mistake: a cloud server's public IP belongs to its provider's NAT).
var ErrNotLocalAddress = errors.New("not an address of this machine")

// ErrPortInUse is returned by Listen when another program already listens on the port.
var ErrPortInUse = errors.New("port already in use")

// Listen opens host:port ("" host = DefaultHost, this machine only).
func Listen(host string, port int) (net.Listener, error) {
	if host == "" {
		host = DefaultHost
	}
	addr := net.JoinHostPort(strings.Trim(host, "[]"), strconv.Itoa(port))
	ln, err := net.Listen("tcp", addr)
	switch {
	case errors.Is(err, syscall.EADDRINUSE):
		return nil, fmt.Errorf("listen on %s: %w", addr, ErrPortInUse)
	case errors.Is(err, syscall.EADDRNOTAVAIL):
		return nil, fmt.Errorf("listen on %s: %w", addr, ErrNotLocalAddress)
	case err != nil:
		return nil, fmt.Errorf("listen on %s: %w", addr, err)
	}
	return ln, nil
}

// FreePort returns the first port after port that is free on host, or 0 if none of the
// next few are.
func FreePort(host string, port int) int {
	for p := port + 1; p <= min(port+50, 65535); p++ {
		if ln, err := Listen(host, p); err == nil {
			ln.Close()
			return p
		}
	}
	return 0
}
