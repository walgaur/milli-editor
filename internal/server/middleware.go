package server

import (
	"context"
	"crypto/subtle"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"strings"
	"sync"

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
	h := hostport
	if host, _, err := net.SplitHostPort(hostport); err == nil {
		h = host
	}
	h = strings.Trim(h, "[]")
	return strings.EqualFold(h, "localhost") || net.ParseIP(h) != nil
}

// onlyMe refuses, when Milli has no password, a connection from this machine that another
// user opened. Without a password, being on this machine is the only proof of who you are,
// and other accounts are on it too: another login, a service, a container sharing the
// machine's network. Linux says which user opened each connection (address.PeerUID); it's
// looked up once per connection. Connections from other machines are left to checkHost
// (Milli listening on every network without a password is the user's choice, warned
// about by setup).
func (s *Server) onlyMe(next http.Handler) http.Handler {
	me := os.Getuid()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if s.cfg.Auth.NeedsPassword() || !loopbackPeer(r.RemoteAddr) {
			next.ServeHTTP(w, r)
			return
		}
		uid, err := s.peerUID(r)
		if err != nil {
			s.cfg.Log.Warn("couldn't tell which user connected, so the request was refused", "remote", r.RemoteAddr, "err", err)
		}
		if err != nil || uid != me {
			writeError(w, http.StatusForbidden, api.CodeForbidden,
				"Milli has no password, so on this machine only the user who runs it can use it. "+
					"To let others in, set a password: `milli password set`.")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// loopbackPeer reports whether a request's connection came from this machine.
func loopbackPeer(remote string) bool {
	ap, err := netip.ParseAddrPort(remote)
	return err == nil && ap.Addr().Unmap().IsLoopback()
}

// connPeer is who opened a connection, looked up the first time a request on it needs it.
type connPeer struct {
	once sync.Once
	uid  int
	err  error
}

type connPeerKey struct{}

// withConnPeer gives each connection a place for its connPeer (http.Server.ConnContext).
func withConnPeer(ctx context.Context, _ net.Conn) context.Context {
	return context.WithValue(ctx, connPeerKey{}, &connPeer{})
}

// peerUID is the user that opened r's connection.
func (s *Server) peerUID(r *http.Request) (int, error) {
	lookup := s.cfg.PeerUID
	if lookup == nil {
		lookup = address.PeerUID
	}
	find := func() (int, error) {
		local := "" // unknown: address.PeerUID refuses it
		if a, ok := r.Context().Value(http.LocalAddrContextKey).(net.Addr); ok {
			local = a.String()
		}
		return lookup(r.RemoteAddr, local)
	}
	p, ok := r.Context().Value(connPeerKey{}).(*connPeer)
	if !ok {
		return find() // not served by Serve (tests)
	}
	p.once.Do(func() { p.uid, p.err = find() })
	return p.uid, p.err
}

// checkOrigin rejects cross-origin requests: a present Origin must be the page's own
// address, i.e. the request's Host, or the public URL (a proxy may rewrite the Host), and
// https:// for a change or a terminal when the request came over HTTPS.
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
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if ip := net.ParseIP(host); err != nil || ip == nil || !ip.IsLoopback() {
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
	h := hostport
	if host, _, err := net.SplitHostPort(hostport); err == nil {
		h = host
	}
	h = strings.Trim(h, "[]")
	if strings.EqualFold(h, "localhost") {
		return true
	}
	ip := net.ParseIP(h)
	return ip != nil && ip.IsLoopback()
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
func (h *handlers) requireEditor(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		write := r.Method != http.MethodGet && r.Method != http.MethodHead
		if write && !strings.HasPrefix(r.URL.Path, apiPrefix+"/pages/") && !h.pages.mayWrite(r.Header.Get(pageHeader)) {
			writeError(w, http.StatusConflict, api.CodeOpenElsewhere, openElsewhere)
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
