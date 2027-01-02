package server

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"crypto/subtle"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"os/user"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"milli/internal/address"
	"milli/internal/api"
)

// The API's own names, shared with the page and the tray.
const (
	cookieName = api.TokenCookie
	pageHeader = api.PageHeader
)

// signInMessage answers API requests without a session.
const signInMessage = "Sign in to use Milli."

// contentSecurityPolicy lets the page run only Milli's own scripts: no inline script, no
// eval, nothing from another site. Text a program prints or a file name that looks like
// HTML can then never run as code in the page, even if some part of the page showed it as
// HTML by mistake. Styles may be inline (the editor engines set theirs that way);
// 'wasm-unsafe-eval' allows WebAssembly only (the VS Code themes' syntax engine), not eval.
const contentSecurityPolicy = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; " +
	"style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; " +
	"connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; " +
	"form-action 'self'; frame-ancestors 'none'"

// securityHeaders asks browsers not to guess content types, not to show Milli inside
// another site's frame, not to pass Milli's address on to sites it links to, and to run
// only Milli's own scripts (contentSecurityPolicy). Over HTTPS, browsers are also told to
// use only HTTPS for this address from now on.
func (s *Server) securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Content-Security-Policy", contentSecurityPolicy)
		h.Set("Referrer-Policy", "no-referrer")
		if overHTTPS(r) {
			h.Set("Strict-Transport-Security", "max-age=31536000")
		}
		next.ServeHTTP(w, r)
	})
}

// checkHost refuses a request whose Host could be another site's name pointing at this
// machine (DNS rebinding: a page on evil.example, its name now resolving to 127.0.0.1, is
// "the same site" as Milli to the browser). That matters only without a password, when
// such a page could sign in: then the Host must be localhost or an IP address (a page
// can't be at an address it doesn't have), and a domain (public URL) isn't allowed at all,
// as a reverse proxy in front makes Milli reachable by anyone who reaches the proxy. With
// a password, any address or domain the user reaches Milli by is fine: the session guards
// everything, and a browser never sends it to another site.
func (s *Server) checkHost(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !s.cfg.Auth.NeedsPassword() {
			if s.cfg.PublicURL != nil {
				writeError(w, http.StatusForbidden, api.CodeForbidden,
					"Milli has a domain (public-url) but no password, and a domain needs one: "+
						"set a password (`milli password set`), or remove the domain (`milli config unset public-url`).")
				return
			}
			if !trustedHost(r.Host) {
				writeError(w, http.StatusForbidden, api.CodeForbidden,
					"Milli has no password, so it only answers to localhost or an IP address: "+
						"set a password (`milli password set`) to use it by a name.")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

// trustedHost reports whether a Host header can't be a name someone else controls:
// localhost or an IP address.
func trustedHost(hostport string) bool {
	h := address.HostName(hostport)
	return strings.EqualFold(h, "localhost") || net.ParseIP(h) != nil
}

// onlyMe refuses a connection from this machine that another user opened, unless Milli
// has a public URL (a reverse proxy in front, which usually runs as its own user; it needs
// a password). Without a password, being on this machine would otherwise be the only proof
// of who you are; with one, a session cookie can still be stolen on this machine (browsers
// send it to every port of the same host, so a server another user runs on localhost:8080
// gets it), and is useless from that user's connections. Other accounts on the machine are
// another login, a service, a container sharing its network. Linux says which user opened
// each connection (address.PeerUID); it's looked up once per connection.
func (s *Server) onlyMe(next http.Handler) http.Handler {
	me := os.Getuid()
	name := strconv.Itoa(me)
	if u, err := user.Current(); err == nil {
		name = u.Username
	}
	refusal := "Milli was reached from this machine by another user than " + name + ", who runs it, so it was refused. " +
		"If that's your reverse proxy, set the address it's reached at: `milli config set public-url https://…`."
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if s.cfg.PublicURL != nil {
			next.ServeHTTP(w, r)
			return
		}
		local, uid, err := s.connPeer(r)
		if !local {
			next.ServeHTTP(w, r) // another machine: the password (or Host checks) decide
			return
		}
		if err != nil {
			s.cfg.Log.Warn("couldn't tell which user connected, so the request was refused", "remote", r.RemoteAddr, "err", err)
		}
		if err != nil || uid != me {
			writeError(w, http.StatusForbidden, api.CodeForbidden, refusal)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// sameMachine reports whether a connection (remote and local are its ends) came from this
// machine: from a loopback address, or from one of the machine's own addresses (another
// user could otherwise skip onlyMe by connecting to 192.168.1.5 instead of 127.0.0.1). A
// link-local IPv6 address comes with its network card's name (fe80::1%eth0), which the
// machine's list doesn't have: it's compared without.
func sameMachine(remote, local string, own func() []netip.Addr) bool {
	r, err := netip.ParseAddrPort(remote)
	if err != nil {
		return false
	}
	ip := r.Addr().Unmap().WithZone("")
	if ip.IsLoopback() {
		return true
	}
	if l, err := netip.ParseAddrPort(local); err == nil && l.Addr().Unmap().WithZone("") == ip {
		return true
	}
	return slices.Contains(own(), ip)
}

// machineAddrs lists this machine's own addresses.
func machineAddrs() []netip.Addr {
	addrs, _ := net.InterfaceAddrs()
	out := make([]netip.Addr, 0, len(addrs))
	for _, a := range addrs {
		if n, ok := a.(*net.IPNet); ok {
			if ip, ok := netip.AddrFromSlice(n.IP); ok {
				out = append(out, ip.Unmap())
			}
		}
	}
	return out
}

// peerInfo is where a connection came from and who opened it, worked out the first time a
// request on it needs it.
type peerInfo struct {
	once  sync.Once
	local bool // from this machine
	uid   int
	err   error
}

type peerInfoKey struct{}

// withPeerInfo gives each connection a place for its peerInfo (http.Server.ConnContext).
func withPeerInfo(ctx context.Context) context.Context {
	return context.WithValue(ctx, peerInfoKey{}, &peerInfo{})
}

// connPeer says whether r's connection came from this machine and, if so, which user
// opened it.
func (s *Server) connPeer(r *http.Request) (local bool, uid int, err error) {
	lookup := s.cfg.PeerUID
	if lookup == nil {
		lookup = address.PeerUID
	}
	find := func(p *peerInfo) {
		localAddr := "" // unknown: address.PeerUID refuses it
		if a, ok := r.Context().Value(http.LocalAddrContextKey).(net.Addr); ok {
			localAddr = a.String()
		}
		if p.local = sameMachine(r.RemoteAddr, localAddr, machineAddrs); p.local {
			p.uid, p.err = lookup(r.RemoteAddr, localAddr)
		}
	}
	p, ok := r.Context().Value(peerInfoKey{}).(*peerInfo)
	if !ok {
		p = &peerInfo{} // not served by Serve (tests): worked out for each request
	}
	p.once.Do(func() { find(p) })
	return p.local, p.uid, p.err
}

// checkOrigin rejects cross-origin requests: a present Origin must be the page's own
// address, i.e. the request's Host, or the public URL (a proxy may rewrite the Host), and
// https:// for a change or a terminal when the request came over HTTPS. Browsers send no
// Origin to load an image, say, but do tell it comes from elsewhere (Sec-Fetch-Site): a page
// on another port of localhost is the same site, so its requests have the session's cookie.
func (s *Server) checkOrigin(next http.Handler) http.Handler {
	public := ""
	if u := s.cfg.PublicURL; u != nil {
		public = u.Host
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if origin := r.Header.Get("Origin"); origin != "" {
			u, err := url.Parse(origin)
			sameHost := err == nil && (u.Host == r.Host || (public != "" && u.Host == public))
			// Over HTTPS, a page at the same address over plain HTTP (injected on the
			// network, say) is another site: it may not change anything or open a terminal.
			// (Reading is safe: without CORS headers it can't see the answer.)
			changes := (r.Method != http.MethodGet && r.Method != http.MethodHead) || isWebSocket(r)
			badScheme := err != nil || (u.Scheme != "http" && u.Scheme != "https") ||
				(overHTTPS(r) && u.Scheme != "https" && changes)
			if !sameHost || badScheme {
				writeError(w, http.StatusForbidden, api.CodeForbidden, "cross-origin request rejected")
				return
			}
		} else if from := r.Header.Get("Sec-Fetch-Site"); from != "" && from != "same-origin" && from != "none" &&
			strings.HasPrefix(r.URL.Path, "/api/") {
			writeError(w, http.StatusForbidden, api.CodeForbidden, "cross-origin request rejected")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// requireAuth requires the signed-in session on API routes (the tray, on this machine,
// uses the token for what it does). A request with the session runs within it: when the
// session ends, its event stream and terminals close at once.
func (s *Server) requireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if session, ok, _ := s.cfg.Auth.Check(sessionCookie(r)); ok {
			ctx, cancel := context.WithCancel(r.Context())
			defer cancel()
			stop := context.AfterFunc(session, cancel)
			defer stop()
			next.ServeHTTP(w, r.WithContext(ctx))
			return
		}
		if c, err := r.Cookie(cookieName); err == nil && s.validToken(c.Value) && trayRequest(r) {
			next.ServeHTTP(w, r)
			return
		}
		writeError(w, http.StatusUnauthorized, api.CodeSignIn, signInMessage)
	})
}

// fromThisMachine reports whether a request came straight from this machine: a loopback
// address, not through a reverse proxy (which adds forwarding headers, or, when it adds
// none, still passes on the browser's Host or Origin), and from a page at a loopback name.
func fromThisMachine(r *http.Request) bool {
	if !address.IsLoopback(address.HostName(r.RemoteAddr)) {
		return false
	}
	for _, h := range []string{"Forwarded", "X-Forwarded-For", "X-Forwarded-Proto", "X-Forwarded-Host", "X-Real-IP"} {
		if r.Header.Get(h) != "" {
			return false
		}
	}
	if !loopbackName(r.Host) {
		return false
	}
	if origin := r.Header.Get("Origin"); origin != "" {
		u, err := url.Parse(origin)
		return err == nil && loopbackName(u.Host)
	}
	return true
}

// loopbackName reports whether a Host (with or without a port) names this machine only:
// localhost or a loopback address.
func loopbackName(hostport string) bool {
	return address.IsLoopback(address.HostName(hostport))
}

// trayRequest reports whether a request may use the token: what the tray does (list the
// programs running, stop one), straight from this machine. Everything else needs the
// session, so the token file alone (a backup, say) opens nothing that matters.
func trayRequest(r *http.Request) bool {
	if !fromThisMachine(r) {
		return false
	}
	p := strings.TrimPrefix(r.URL.Path, apiPrefix)
	switch {
	case r.Method == http.MethodGet && p == "/runs":
		return true
	case r.Method == http.MethodPost && strings.HasPrefix(p, "/run/") && strings.HasSuffix(p, "/stop") && strings.Count(p, "/") == 3:
		return true
	}
	return false
}

// requireEditor refuses changes from an editor page that doesn't have the editor (one
// left open elsewhere, e.g. a laptop waking up): only one place edits at a time.
// Requests without the header (the tray, the CLI) and the /pages endpoints pass.
func (s *Server) requireEditor(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		write := r.Method != http.MethodGet && r.Method != http.MethodHead
		if write && !strings.HasPrefix(r.URL.Path, apiPrefix+"/pages/") && !s.pages.mayWrite(r.Header.Get(pageHeader)) {
			writeErr(w, errOpenElsewhere)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) validToken(tok string) bool {
	want := s.cfg.Token()
	return tok != "" && want != "" && subtle.ConstantTimeCompare([]byte(tok), []byte(want)) == 1
}

// overHTTPS reports whether the browser reached milli over HTTPS, directly or through a
// reverse proxy that says so. The session cookie is then marked Secure: never sent over
// plain HTTP.
func overHTTPS(r *http.Request) bool {
	return r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
}

// logRequests logs every request at debug level (MILLI_LOG=debug), and every server error
// (5xx) as an error with what it answered, so a failure the page shows is in the log too.
func (s *Server) logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w}
		next.ServeHTTP(rec, r)
		status := cmp.Or(rec.status, http.StatusOK)
		switch {
		case status >= 500:
			s.cfg.Log.Error("request failed", "method", r.Method, "path", r.URL.Path, "status", status,
				"answer", strings.TrimSpace(rec.body.String()))
		case s.cfg.Log.Enabled(r.Context(), slog.LevelDebug):
			s.cfg.Log.Debug("request", "method", r.Method, "path", r.URL.Path, "status", status, "took", time.Since(start).Round(time.Millisecond))
		}
	})
}

// statusRecorder notes a response's status, and the start of a server error's body. The
// event stream and terminals need its FlushError, Hijack and Unwrap (http.ResponseController).
type statusRecorder struct {
	http.ResponseWriter
	status int
	body   bytes.Buffer
}

func (r *statusRecorder) WriteHeader(status int) {
	if r.status == 0 {
		r.status = status
	}
	r.ResponseWriter.WriteHeader(status)
}

func (r *statusRecorder) Write(p []byte) (int, error) {
	if r.status == 0 {
		r.status = http.StatusOK
	}
	if r.status >= 500 && r.body.Len() < 1024 {
		r.body.Write(p[:min(len(p), 1024-r.body.Len())])
	}
	return r.ResponseWriter.Write(p)
}

// FlushError (not Flush, which can't tell) says when the connection broke: the event stream
// then keeps what it couldn't send.
func (r *statusRecorder) FlushError() error {
	return http.NewResponseController(r.ResponseWriter).Flush()
}

func (r *statusRecorder) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	h, ok := r.ResponseWriter.(http.Hijacker)
	if !ok {
		return nil, nil, http.ErrNotSupported
	}
	return h.Hijack()
}

func (r *statusRecorder) Unwrap() http.ResponseWriter { return r.ResponseWriter }
