package address

import (
	"errors"
	"net"
	"net/url"
	"testing"
)

func TestListenPortInUse(t *testing.T) {
	ln, err := Listen("", 0)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	port := ln.Addr().(*net.TCPAddr).Port

	if _, err := Listen("", port); !errors.Is(err, ErrPortInUse) {
		t.Fatalf("Listen on a busy port: err = %v, want ErrPortInUse", err)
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
		{"", nil, "http://localhost:7070/?token=t"},
		{"127.0.0.1", nil, "http://localhost:7070/?token=t"},
		{"", pub, "https://milli.example.com/?token=t"},
		{"0.0.0.0", pub, "https://milli.example.com/?token=t"},
		{"10.1.2.3", nil, "http://10.1.2.3:7070/?token=t"},
		{"::5", nil, "http://[::5]:7070/?token=t"},
	}
	for _, c := range cases {
		if got := Links(c.host, 7070, c.public, "t"); got[0] != c.want {
			t.Errorf("Links(%q, %v) = %v, want first %q", c.host, c.public, got, c.want)
		}
	}
	// Every interface: the machine's addresses, then localhost last.
	all := Links("0.0.0.0", 7070, nil, "t")
	if all[len(all)-1] != "http://localhost:7070/?token=t" {
		t.Errorf("Links(0.0.0.0) = %v, want localhost last", all)
	}
}
