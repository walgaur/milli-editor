package address

import (
	"net"
	"net/netip"
	"os"
	"testing"
)

// A real connection over loopback: the user that opened it is this test's.
func TestPeerUID(t *testing.T) {
	for _, network := range []string{"tcp4", "tcp6"} {
		host := map[string]string{"tcp4": "127.0.0.1:0", "tcp6": "[::1]:0"}[network]
		ln, err := net.Listen(network, host)
		if err != nil {
			t.Logf("%s: %v (skipped)", network, err)
			continue
		}
		client, err := net.Dial(network, ln.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		server, err := ln.Accept()
		if err != nil {
			t.Fatal(err)
		}
		uid, err := PeerUID(server.RemoteAddr().String(), server.LocalAddr().String())
		if err != nil || uid != os.Getuid() {
			t.Errorf("%s: uid %d, %v; want %d", network, uid, err, os.Getuid())
		}
		_ = client.Close()
		_ = server.Close()
		_ = ln.Close()
	}
	if _, err := PeerUID("127.0.0.1:1", "127.0.0.1:2"); err == nil {
		t.Error("a connection that doesn't exist was found")
	}
	if _, err := PeerUID("not an address", "127.0.0.1:2"); err == nil {
		t.Error("a bad address was accepted")
	}
}

func TestFindPeer(t *testing.T) {
	table := []byte(`  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:1B9E 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 1 1 0 100 0 0 10 0
   1: 0100007F:C350 0100007F:1B9E 01 00000000:00000000 00:00000000 00000000  1001        0 2 1 0 20 4 30 10 -1
   2: 0100007F:1B9E 0100007F:C350 01 00000000:00000000 00:00000000 00000000  1000        0 3 1 0 20 4 30 10 -1
`)
	client := netip.MustParseAddrPort("127.0.0.1:50000") // 0xC350
	server := netip.MustParseAddrPort("127.0.0.1:7070")  // 0x1B9E
	if uid, ok := findPeer(table, client, server); !ok || uid != 1001 {
		t.Errorf("got %d %v, want 1001 (the client's socket, not the server's)", uid, ok)
	}
	if _, ok := findPeer(table, netip.MustParseAddrPort("127.0.0.1:50001"), server); ok {
		t.Error("found a socket that isn't there")
	}
	// IPv6: ::1 is 15 zero bytes then 1, written as four little-endian words.
	table6 := []byte(`  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid
   0: 00000000000000000000000001000000:C350 00000000000000000000000001000000:1B9E 01 00000000:00000000 00:00000000 00000000  1002
`)
	if uid, ok := findPeer(table6, netip.MustParseAddrPort("[::1]:50000"), netip.MustParseAddrPort("[::1]:7070")); !ok || uid != 1002 {
		t.Errorf("IPv6: got %d %v", uid, ok)
	}
}
