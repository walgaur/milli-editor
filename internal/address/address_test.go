package address

import (
	"errors"
	"net"
	"net/url"
	"strconv"
	"strings"
	"testing"

	"milli/internal/testenv"
)

func TestListenPortInUse(t *testing.T) {
	lns, err := Listen("", 0)
	if err != nil {
		t.Fatal(err)
	}
	defer lns.Close()
	port := lns.Port()

	if _, err := Listen("", port); !isPortInUse(err) {
		t.Fatalf("Listen on a busy port: err = %v, want a PortInUseError", err)
	}
	free := FreePort("", port)
	if free <= port {
		t.Fatalf("FreePort(%d) = %d", port, free)
	}
	other, err := Listen("", free)
	if err != nil {
		t.Fatalf("FreePort's port isn't free: %v", err)
	}
	other.Close()
}

func isPortInUse(err error) bool {
	_, ok := errors.AsType[*PortInUseError](err)
	return ok
}

// Where Milli's links say localhost, no other program can listen at localhost's other
// address, ::1, on the same port.
func TestListenHoldsBothLocalhosts(t *testing.T) {
	if ln, err := net.Listen("tcp", "[::1]:0"); err != nil {
		testenv.Need(t, "ipv6", "no IPv6 loopback address")
	} else {
		ln.Close()
	}
	for _, host := range []string{"", "127.0.0.1", "localhost", "0.0.0.0"} {
		lns, err := Listen(host, 0)
		if err != nil {
			t.Fatalf("%q: %v", host, err)
		}
		for _, other := range []string{"127.0.0.1", "::1", "::"} {
			if ln, err := net.Listen("tcp", net.JoinHostPort(other, strconv.Itoa(lns.Port()))); err == nil {
				ln.Close()
				t.Errorf("Milli on %q: another program can listen on %s", host, other)
			}
		}
		lns.Close()
	}
	// One address of its own: only that one.
	lns, err := Listen("127.0.0.2", 0)
	if err != nil || len(lns) != 1 {
		t.Errorf("127.0.0.2: %v, %v", lns, err)
	}
	lns.Close()

	// Taken already: refused, naming it, and 127.0.0.1 is let go.
	taken, err := net.Listen("tcp", "[::1]:0")
	if err != nil {
		t.Fatal(err)
	}
	defer taken.Close()
	port := taken.Addr().(*net.TCPAddr).Port
	if _, err := Listen("", port); !isPortInUse(err) || !strings.Contains(err.Error(), "[::1]:") {
		t.Fatalf("::1 taken: err = %v, want a PortInUseError for it", err)
	}
	four, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
	if err != nil {
		t.Fatalf("127.0.0.1 is still held: %v", err)
	}
	four.Close()
	if free := FreePort("", port-1); free == port {
		t.Error("FreePort gives a port that's taken on ::1")
	}
}

func TestListenNotLocalAddress(t *testing.T) {
	// 192.0.2.0/24 is reserved for documentation: never an address of this machine.
	if _, err := Listen("192.0.2.7", 0); !errors.Is(err, ErrNotLocalAddress) {
		t.Fatalf("err = %v, want ErrNotLocalAddress", err)
	}
}

func TestParsePublicURL(t *testing.T) {
	for in, want := range map[string]string{
		"":                           "",
		"https://milli.example.com":  "https://milli.example.com",
		"https://Milli.Example.com/": "https://milli.example.com",
		"http://10.0.0.5:8080":       "http://10.0.0.5:8080",
		"https://x.example:443":      "https://x.example", // as browsers write it
		"http://[::1]:80/":           "http://[::1]",
		"http://x.example:443":       "http://x.example:443",
	} {
		u, err := ParsePublicURL(in)
		if err != nil {
			t.Errorf("%q: %v", in, err)
			continue
		}
		if got := ""; u != nil {
			got = u.String()
			if got != want {
				t.Errorf("%q = %q, want %q", in, got, want)
			}
		} else if want != "" {
			t.Errorf("%q = nil, want %q", in, want)
		}
	}
	for _, bad := range []string{"milli.example.com", "ftp://x", "https://", "https://x/milli", "https://u:p@x", "https://x/?a=1"} {
		if _, err := ParsePublicURL(bad); err == nil {
			t.Errorf("%q: want an error", bad)
		}
	}
}

func TestLinks(t *testing.T) {
	pub, _ := ParsePublicURL("https://milli.example.com")
	cases := []struct {
		host   string
		public *url.URL
		want   string
	}{
		{"", nil, "http://localhost:7070/"},
		{"127.0.0.1", nil, "http://localhost:7070/"},
		{"", pub, "https://milli.example.com/"},
		{"0.0.0.0", pub, "https://milli.example.com/"},
		{"10.1.2.3", nil, "http://10.1.2.3:7070/"},
		{"::5", nil, "http://[::5]:7070/"},
	}
	for _, c := range cases {
		if got := Links(c.host, 7070, c.public); got[0] != c.want {
			t.Errorf("Links(%q, %v) = %v, want first %q", c.host, c.public, got, c.want)
		}
	}
	// Every interface: the machine's addresses, then localhost last.
	all := Links("0.0.0.0", 7070, nil)
	if all[len(all)-1] != "http://localhost:7070/" {
		t.Errorf("Links(0.0.0.0) = %v, want localhost last", all)
	}
}

// The link from this machine: localhost when any loopback reaches Milli, else the one
// address it listens on.
func TestLocalURL(t *testing.T) {
	for host, want := range map[string]string{
		"":            "http://localhost:7070/",
		"127.0.0.1":   "http://localhost:7070/",
		"localhost":   "http://localhost:7070/",
		"0.0.0.0":     "http://localhost:7070/",
		"::":          "http://localhost:7070/",
		"::1":         "http://[::1]:7070/",
		"[::1]":       "http://[::1]:7070/",
		"192.168.1.5": "http://192.168.1.5:7070/",
		"127.0.0.2":   "http://127.0.0.2:7070/",
	} {
		if got := LocalURL(host, 7070); got != want {
			t.Errorf("LocalURL(%q) = %s, want %s", host, got, want)
		}
	}
}

func TestLoopbackNames(t *testing.T) {
	for in, want := range map[string]string{
		"localhost:8080": "localhost", "[::1]:80": "::1", "127.0.0.1": "127.0.0.1",
		"[::1]": "::1", "example.com": "example.com", "": "",
	} {
		if got := HostName(in); got != want {
			t.Errorf("HostName(%q) = %q, want %q", in, got, want)
		}
	}
	for name, want := range map[string]bool{
		"localhost": true, "LocalHost": true, "127.0.0.1": true, "127.0.0.2": true, "::1": true, "[::1]": true,
		"": false, "0.0.0.0": false, "192.168.1.5": false, "localhost.example.com": false,
	} {
		if got := IsLoopback(name); got != want {
			t.Errorf("IsLoopback(%q) = %v", name, got)
		}
	}
	if !IsLocal("") || IsLocal("0.0.0.0") {
		t.Error(`IsLocal: "" is the default host (this machine only), 0.0.0.0 every network`)
	}
}

func TestParsePortAndHost(t *testing.T) {
	for in, want := range map[string]int{"1": 1, "7070": 7070, " 65535 ": 65535, "0": 0, "65536": 0, "-1": 0, "http": 0, "": 0} {
		got, err := ParsePort(in)
		if got != want || (err == nil) != (want != 0) {
			t.Errorf("ParsePort(%q) = %d, %v", in, got, err)
		}
	}
	for in, want := range map[string]string{"0.0.0.0": "0.0.0.0", "[::1]": "::1", "LocalHost": "localhost", "127.0.0.1": "127.0.0.1", "example.com": "", "": "", "1.2.3": ""} {
		got, err := ParseHost(in)
		if got != want || (err == nil) != (want != "") {
			t.Errorf("ParseHost(%q) = %q, %v", in, got, err)
		}
	}
}
