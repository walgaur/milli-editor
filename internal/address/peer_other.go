//go:build !linux

package address

import "errors"

// PeerUID: which user opened a connection is read from Linux's /proc/net/tcp
// (peer_linux.go). Elsewhere it can't be told, so a connection from this machine is
// refused (the server's onlyMe), not trusted.
func PeerUID(remote, local string) (int, error) {
	return 0, errors.New("which user opened a connection can only be told on Linux")
}
