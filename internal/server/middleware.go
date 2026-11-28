package server

import (
	"crypto/subtle"
	"net/http"
	"net/url"
	"strconv"

	"milli/internal/api"
)

const cookieName = "milli_token"

// allowedHosts are the Host values accepted (DNS rebinding protection).
func (s *Server) allowedHosts() map[string]bool {
	port := strconv.Itoa(s.cfg.Port)
	return map[string]bool{"localhost:" + port: true, "127.0.0.1:" + port: true}
}

// checkHost rejects requests whose Host header is not localhost/127.0.0.1 on our port.
func (s *Server) checkHost(next http.Handler) http.Handler {
	allowed := s.allowedHosts()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !allowed[r.Host] {
			writeError(w, http.StatusForbidden, api.CodeForbidden, "invalid Host header")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// checkOrigin rejects cross-origin requests: a present Origin must be our own origin.
func (s *Server) checkOrigin(next http.Handler) http.Handler {
	allowed := s.allowedHosts()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if origin := r.Header.Get("Origin"); origin != "" {
			u, err := url.Parse(origin)
			if err != nil || u.Scheme != "http" || !allowed[u.Host] {
				writeError(w, http.StatusForbidden, api.CodeForbidden, "cross-origin request rejected")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

// requireAuth requires the token cookie on API routes.
func (s *Server) requireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := r.Cookie(cookieName)
		if err != nil || !s.validToken(c.Value) {
			writeError(w, http.StatusUnauthorized, api.CodeUnauthorized,
				"Open milli using the link printed in your terminal (milli url).")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// tokenLogin turns ?token=<valid> into an HttpOnly cookie and redirects to the clean URL.
// Pages are served without auth; the UI shows a "use the link" page when the API says 401.
func (s *Server) tokenLogin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if !q.Has("token") {
			next.ServeHTTP(w, r)
			return
		}
		if s.validToken(q.Get("token")) {
			http.SetCookie(w, &http.Cookie{
				Name:     cookieName,
				Value:    s.cfg.Token(),
				Path:     "/",
				HttpOnly: true,
				SameSite: http.SameSiteStrictMode,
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

func (s *Server) validToken(tok string) bool {
	want := s.cfg.Token()
	return tok != "" && want != "" && subtle.ConstantTimeCompare([]byte(tok), []byte(want)) == 1
}
