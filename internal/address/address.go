// Package address knows where Milli can be reached: the host it listens on, the links to
// open it at, its public URL behind a proxy, and opening the listening socket; and which
// user opened a connection from this machine (peer_linux.go). The server, the CLI and the
// tray share it.
package address

import (
	"fmt"
	"net"
	"net/url"
	"strconv"
	"strings"
)

// DefaultHost is where Milli listens unless told otherwise: this machine only.
const DefaultHost = "127.0.0.1"

// IsLocal reports whether Milli listening on host can only be reached from this machine.
// "" means DefaultHost.
func IsLocal(host string) bool {
	return host == "" || IsLoopback(host)
}

// IsLoopback reports whether name is localhost or a loopback address (brackets allowed).
func IsLoopback(name string) bool {
	name = strings.Trim(name, "[]")
	if strings.EqualFold(name, "localhost") {
		return true
	}
	ip := net.ParseIP(name)
	return ip != nil && ip.IsLoopback()
}

// ValidPort reports whether p is a port Milli can listen on.
func ValidPort(p int) bool { return p >= 1 && p <= 65535 }

// ParsePort reads a port number typed by the user.
func ParsePort(s string) (int, error) {
	p, err := strconv.Atoi(strings.TrimSpace(s))
	if err != nil || !ValidPort(p) {
		return 0, fmt.Errorf("the port must be a number from 1 to 65535, not %q", s)
	}
	return p, nil
}

// ParseHost reads an address to listen on: localhost or an IP address (brackets allowed).
// It returns it as Milli keeps it (lower case, no brackets).
func ParseHost(s string) (string, error) {
	h := strings.ToLower(strings.Trim(strings.TrimSpace(s), "[]"))
	if h != "localhost" && net.ParseIP(h) == nil {
		return "", fmt.Errorf("the host must be an IP address such as 0.0.0.0 or 127.0.0.1, not %q", s)
	}
	return h, nil
}

// HostName is the host of host[:port] (a Host header, a connection's address), without
// an IPv6 address's brackets.
func HostName(hostport string) string {
	if host, _, err := net.SplitHostPort(hostport); err == nil {
		return host
	}
	return strings.Trim(hostport, "[]")
}

// ParsePublicURL checks the address users open milli at when it sits behind a reverse
// proxy or a domain, e.g. "https://milli.example.com". Only scheme and host count: no
// path, query or user info. "" means none. The scheme's own port (:443 for https) is left
// out, as browsers do in the Origin they send.
func ParsePublicURL(s string) (*url.URL, error) {
	if s == "" {
		return nil, nil
	}
	u, err := url.Parse(s)
	if err != nil {
		return nil, fmt.Errorf("public URL %q: %w", s, err)
	}
	switch {
	case u.Scheme != "http" && u.Scheme != "https":
		return nil, fmt.Errorf("public URL %q must start with https:// or http://", s)
	case u.Host == "":
		return nil, fmt.Errorf("public URL %q has no host", s)
	case u.User != nil || u.RawQuery != "" || u.Fragment != "":
		return nil, fmt.Errorf("public URL %q must be just scheme and host", s)
	case u.Path != "" && u.Path != "/":
		return nil, fmt.Errorf("public URL %q can't have a path: milli must be served at the root of its address", s)
	}
	ownPort := map[string]string{"http": ":80", "https": ":443"}[u.Scheme]
	return &url.URL{Scheme: u.Scheme, Host: strings.TrimSuffix(strings.ToLower(u.Host), ownPort)}, nil
}

// Links are the addresses to open milli at, best first.
//   - With a public URL: that URL.
//   - Listening on this machine only: http://localhost:<port>.
//   - Listening on all interfaces (0.0.0.0 or ::): this machine's main network address,
//     then localhost. Behind NAT (a cloud server) that's the private address.
//   - Listening on one address: that address.
func Links(host string, port int, public *url.URL) []string {
	link := func(base string) string { return base + "/" }
	if public != nil {
		return []string{link(public.String())}
	}
	if IsLocal(host) {
		return []string{link("http://localhost:" + strconv.Itoa(port))}
	}
	ip := net.ParseIP(strings.Trim(host, "[]"))
	if ip == nil || !ip.IsUnspecified() {
		return []string{link("http://" + net.JoinHostPort(strings.Trim(host, "[]"), strconv.Itoa(port)))}
	}
	var links []string
	if a := primaryAddress(); a != "" {
		links = append(links, link("http://"+net.JoinHostPort(a, strconv.Itoa(port))))
	}
	return append(links, link("http://localhost:"+strconv.Itoa(port)))
}

// primaryAddress is this machine's main network address: the one its default route
// uses (found without sending anything; a UDP "connection" only picks a route). Docker
// bridges, VPNs and VM networks are skipped this way. "" when there's no route.
func primaryAddress() string {
	c, err := net.Dial("udp", "192.0.2.1:9") // documentation address: never contacted
	if err != nil {
		return ""
	}
	defer c.Close()
	a, ok := c.LocalAddr().(*net.UDPAddr)
	if !ok || a.IP.IsLoopback() {
		return ""
	}
	return a.IP.String()
}

// URL is the link to Milli on this machine.
func URL(port int) string {
	return fmt.Sprintf("http://localhost:%d/", port)
}

// LocalHost is the address to reach a Milli listening on host from this machine: "" when
// any loopback address does (it listens on all of them, on every network, or on
// 127.0.0.1), else the one address it listens on (::1, 127.0.0.2, 192.168.1.5).
func LocalHost(host string) string {
	h := strings.Trim(host, "[]")
	if h == "" || strings.EqualFold(h, "localhost") {
		return ""
	}
	ip := net.ParseIP(h)
	if ip == nil || ip.IsUnspecified() || ip.Equal(net.IPv4(127, 0, 0, 1)) {
		return ""
	}
	return ip.String()
}

// LocalURL is the link to open a Milli listening on host and port from this machine:
// localhost, unless it listens on one address only.
func LocalURL(host string, port int) string {
	if h := LocalHost(host); h != "" {
		return "http://" + net.JoinHostPort(h, strconv.Itoa(port)) + "/"
	}
	return URL(port)
}
