package server

import (
	"context"
	"crypto/subtle"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"milli/internal/address"
	"milli/internal/api"
)

// The API's own names, shared with the page and the tray.
const (
	cookieName = api.TokenCookie
	pageHeader = api.PageHeader
)

// signInMessage answers API requests without a session in public mode.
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
// another site's frame, not to pass Milli's address (with the token of a first link) on to
// sites it links to, and to run only Milli's own scripts (contentSecurityPolicy). In public mode over HTTPS, browsers are also told to use only
// HTTPS for this address from now on.
func (s *Server) securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Content-Security-Policy", contentSecurityPolicy)
		h.Set("Referrer-Policy", "no-referrer")
		if s.cfg.Auth != nil && overHTTPS(r) {
			h.Set("Strict-Transport-Security", "max-age=31536000")
		}
		next.ServeHTTP(w, r)
	})
}

// allowedHosts are the Host values accepted (DNS rebinding protection), or nil to accept
// any: when milli listens beyond this machine, users reach it by whatever address or
// domain points at it, and the token still guards everything. In public mode, the
// session does: a browser never sends it to another site, so any address is fine (and
// the reverse proxy's domain needn't be configured).
func (s *Server) allowedHosts() map[string]bool {
	if !address.IsLocal(s.cfg.Host) || s.cfg.Auth != nil {
		return nil
	}
	port := strconv.Itoa(s.cfg.Port)
	allowed := map[string]bool{"localhost:" + port: true, "127.0.0.1:" + port: true, "[::1]:" + port: true}
	if s.cfg.Port == 80 { // browsers leave the default port out of the Host
		allowed["localhost"], allowed["127.0.0.1"], allowed["[::1]"] = true, true, true
	}
	if u := s.cfg.PublicURL; u != nil {
		allowed[u.Host] = true // a reverse proxy that passes the browser's Host through
	}
	return allowed
}

// checkHost rejects requests whose Host header milli doesn't answer to.
func (s *Server) checkHost(next http.Handler) http.Handler {
	allowed := s.allowedHosts()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if allowed != nil && !allowed[r.Host] {
			writeError(w, http.StatusForbidden, api.CodeForbidden, "invalid Host header")
			return
		}
		next.ServeHTTP(w, r)
	})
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

// requireAuth requires the token cookie on API routes, or in public mode the signed-in
// session (the tray and the CLI on this machine still use the token, which public mode
// never puts in a link). A request with the session runs within it: when the session
// ends, its event stream and terminals close at once.
func (s *Server) requireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if s.cfg.Auth != nil {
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
			return
		}
		c, err := r.Cookie(cookieName)
		if err != nil || !s.validToken(c.Value) {
			writeError(w, http.StatusUnauthorized, api.CodeUnauthorized,
				"Open milli using the link printed in your terminal (milli url).")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// trayRequest reports whether a request may use the token in public mode: what the tray
// does (list the programs running, stop one), straight from this machine, not through the
// reverse proxy (which adds forwarding headers). Everything else needs the session, so the
// token file alone (a backup, say) opens nothing that matters.
func trayRequest(r *http.Request) bool {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if ip := net.ParseIP(host); err != nil || ip == nil || !ip.IsLoopback() {
		return false
	}
	for _, h := range []string{"Forwarded", "X-Forwarded-For", "X-Forwarded-Proto", "X-Forwarded-Host", "X-Real-IP"} {
		if r.Header.Get(h) != "" {
			return false
		}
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

// tokenLogin turns ?token=<valid> into an HttpOnly cookie and redirects to the clean URL.
// Pages are served without auth; the UI shows a "use the link" page when the API says 401.
// Public mode signs in with a password instead: a ?token= is only taken off the address.
func (s *Server) tokenLogin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if !q.Has("token") {
			next.ServeHTTP(w, r)
			return
		}
		if s.cfg.Auth == nil && s.validToken(q.Get("token")) {
			http.SetCookie(w, &http.Cookie{
				Name:     cookieName,
				Value:    s.cfg.Token(),
				Path:     "/",
				HttpOnly: true,
				SameSite: http.SameSiteStrictMode,
				Secure:   overHTTPS(r),
				MaxAge:   400 * 24 * 60 * 60, // browsers cap cookie lifetime at ~400 days
			})
		}
		q.Del("token")
		clean := *r.URL
		clean.RawQuery = q.Encode()
		w.Header().Set("Cache-Control", "no-store")
		http.Redirect(w, r, clean.RequestURI(), http.StatusSeeOther)
	})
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
// reverse proxy that says so. The cookie is then marked Secure: never sent over plain HTTP.
func overHTTPS(r *http.Request) bool {
	return r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
}
