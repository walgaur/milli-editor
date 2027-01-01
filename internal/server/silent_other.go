//go:build !linux

package server

import "net"

// dropSilent: the time limit for a dead connection can be set on Linux only (silent_linux.go).
func dropSilent(net.Conn) {}
