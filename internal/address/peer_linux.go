package address

import (
	"bufio"
	"bytes"
	"encoding/hex"
	"errors"
	"net/netip"
	"os"
	"strconv"
	"strings"
)

// PeerUID says which user opened a TCP connection that came from this machine: remote is
// the connection's address as the server sees it (the client's end), local the server's
// end. Linux lists every TCP socket with its owner in /proc/net/tcp and /proc/net/tcp6; the
// client's socket is the one whose own address is remote and whose peer is local.
func PeerUID(remote, local string) (int, error) {
	r, err := netip.ParseAddrPort(remote)
	if err != nil {
		return 0, err
	}
	l, err := netip.ParseAddrPort(local)
	if err != nil {
		return 0, err
	}
	for _, table := range []string{"/proc/net/tcp", "/proc/net/tcp6"} {
		data, err := os.ReadFile(table)
		if err != nil {
			continue
		}
		if uid, ok := findPeer(data, r, l); ok {
			return uid, nil
		}
	}
	return 0, errors.New("the connection isn't in /proc/net/tcp")
}

// findPeer looks through one /proc/net/tcp table for the socket at mine talking to theirs,
// and returns its owner's uid. A line is
//
//	sl local_address rem_address st tx_queue:rx_queue tr:tm->when retrnsmt uid …
//
// with addresses as hex (each 32-bit word in the machine's byte order) and ports as hex.
func findPeer(table []byte, mine, theirs netip.AddrPort) (int, bool) {
	sc := bufio.NewScanner(bytes.NewReader(table))
	sc.Scan() // the header
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) < 8 {
			continue
		}
		local, ok1 := parseProcAddr(f[1])
		remote, ok2 := parseProcAddr(f[2])
		if !ok1 || !ok2 || !sameAddrPort(local, mine) || !sameAddrPort(remote, theirs) {
			continue
		}
		if uid, err := strconv.Atoi(f[7]); err == nil {
			return uid, true
		}
	}
	return 0, false
}

// sameAddrPort compares addresses, taking 127.0.0.1 and ::ffff:127.0.0.1 as the same, and
// fe80::1%eth0 and fe80::1 (/proc doesn't say the network card).
func sameAddrPort(a, b netip.AddrPort) bool {
	return a.Port() == b.Port() && a.Addr().Unmap().WithZone("") == b.Addr().Unmap().WithZone("")
}

// parseProcAddr reads "0100007F:1F90" (IPv4) or a 32-digit IPv6 address and a port.
func parseProcAddr(s string) (netip.AddrPort, bool) {
	hexAddr, hexPort, ok := strings.Cut(s, ":")
	if !ok {
		return netip.AddrPort{}, false
	}
	port, err := strconv.ParseUint(hexPort, 16, 16)
	if err != nil {
		return netip.AddrPort{}, false
	}
	raw, err := hex.DecodeString(hexAddr)
	if err != nil || (len(raw) != 4 && len(raw) != 16) {
		return netip.AddrPort{}, false
	}
	// Each 32-bit word is written in the machine's order: little-endian on every machine
	// Milli is built for (amd64, arm64).
	for i := 0; i < len(raw); i += 4 {
		raw[i], raw[i+1], raw[i+2], raw[i+3] = raw[i+3], raw[i+2], raw[i+1], raw[i]
	}
	addr, _ := netip.AddrFromSlice(raw)
	return netip.AddrPortFrom(addr, uint16(port)), true
}
