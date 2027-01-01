package server

import (
	"net"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

// silentAfter: a connection whose other end confirms nothing it's sent for this long is
// dead: a laptop that went to sleep, Wi-Fi that's gone.
const silentAfter = 30 * time.Second

// dropSilent makes Linux close c once it's dead; its own limit is 15 minutes or more, and the
// page's programs would run on until then. The event stream always has something to confirm
// (sseHeartbeat), and Go's keep-alive probes cover the other connections, so a dead one is
// noticed within a minute.
func dropSilent(c net.Conn) {
	sc, ok := c.(syscall.Conn)
	if !ok {
		return
	}
	raw, err := sc.SyscallConn()
	if err != nil {
		return
	}
	// Failing isn't a reason to refuse the connection: Linux's limit stays.
	_ = raw.Control(func(fd uintptr) {
		_ = unix.SetsockoptInt(int(fd), unix.IPPROTO_TCP, unix.TCP_USER_TIMEOUT, int(silentAfter.Milliseconds()))
	})
}
