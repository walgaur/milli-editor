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

// PortInUseError is returned by Listen when another program already listens on the port.
type PortInUseError struct {
	Addr string // where: "127.0.0.1:7070" or "[::1]:7070"
}

func (e *PortInUseError) Error() string { return "listen on " + e.Addr + ": port already in use" }

// Listeners are the sockets Milli listens on, all on the same port.
type Listeners []net.Listener

// Port is the port they listen on.
func (l Listeners) Port() int { return l[0].Addr().(*net.TCPAddr).Port }

// Close closes all of them.
func (l Listeners) Close() {
	for _, ln := range l {
		_ = ln.Close()
	}
}

// Listen opens host:port ("" host = DefaultHost, this machine only).
//
// "localhost", which Milli's links say, is two addresses: 127.0.0.1 and ::1, and browsers
// may try ::1 first. Left alone, another account on this machine could listen there on the
// same port, and its page would be Milli's to the browser. So where Milli listens on
// 127.0.0.1 (or 0.0.0.0, which has only IPv4 addresses), it listens on ::1 too, and when
// that is taken already, Listen fails.
func Listen(host string, port int) (Listeners, error) {
	if host == "" {
		host = DefaultHost
	}
	ln, err := listenOn(host, port)
	if err != nil {
		return nil, err
	}
	lns := Listeners{ln}
	if ip := ln.Addr().(*net.TCPAddr).IP; !ip.Equal(net.IPv4(127, 0, 0, 1)) && !ip.Equal(net.IPv4zero) {
		return lns, nil
	}
	six, err := listenOn("::1", lns.Port())
	switch {
	case errors.Is(err, ErrNotLocalAddress), errors.Is(err, syscall.EAFNOSUPPORT):
		return lns, nil // IPv6 is off on this machine: nobody can listen there
	case err != nil:
		lns.Close()
		return nil, err
	}
	return append(lns, six), nil
}

func listenOn(host string, port int) (net.Listener, error) {
	addr := net.JoinHostPort(strings.Trim(host, "[]"), strconv.Itoa(port))
	ln, err := net.Listen("tcp", addr)
	switch {
	case errors.Is(err, syscall.EADDRINUSE):
		return nil, &PortInUseError{Addr: addr}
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
		if lns, err := Listen(host, p); err == nil {
			lns.Close()
			return p
		}
	}
	return 0
}
