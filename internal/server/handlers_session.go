package server

import (
	"errors"
	"net"
	"net/http"
	"strings"

	"milli/internal/api"
	"milli/internal/auth"
)

// Signing in, in public mode (Config.Auth). These answer without a session; the rest of
// the API needs one (requireAuth).

// sessionStatus is GET /session: the mode, what signing in needs, whether this browser is
// signed in, and why it was signed out.
func (s *Server) sessionStatus(w http.ResponseWriter, r *http.Request) {
	st := api.SessionStatus{Mode: api.ModePrivate}
	if s.cfg.Auth == nil {
		c, err := r.Cookie(cookieName)
		st.SignedIn = err == nil && s.validToken(c.Value)
		writeJSON(w, http.StatusOK, st)
		return
	}
	st.Mode = api.ModePublic
	st.TOTP = s.cfg.Auth.NeedsCode()
	_, ok, ended := s.cfg.Auth.Check(sessionCookie(r))
	st.SignedIn = ok
	if ok {
		st.SignOutAfter = int(s.cfg.Auth.SignOutAfter().Minutes())
	}
	if ended != nil {
		st.Ended = &api.SessionEnded{Reason: ended.Reason, At: ended.At, IP: ended.IP}
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, st)
}

// signIn is POST /session: the password (and the TOTP code) start a session, ending the
// one before. HTTPS is up to whoever runs Milli (a reverse proxy in front); over it, the
// cookie is HTTPS-only too.
func (s *Server) signIn(w http.ResponseWriter, r *http.Request) {
	if s.cfg.Auth == nil {
		writeError(w, http.StatusBadRequest, api.CodeBadRequest, "Milli is in private mode: open it with the link from `milli url`.")
		return
	}
	var req api.SignInRequest
	if err := decode(w, r, maxSmallBody, &req); err != nil {
		writeErr(w, err)
		return
	}
	id, err := s.cfg.Auth.SignIn(req.Password, req.Code, clientIP(r))
	switch {
	case errors.Is(err, auth.ErrWrongSignIn), errors.Is(err, auth.ErrNotSetUp):
		writeErr(w, err)
		return
	case err != nil:
		// Anything else (login.toml can't be read, say) stays in the log: the message could
		// quote the file, and this answers people who aren't signed in.
		s.cfg.Log.Error("sign-in failed", "err", err)
		writeError(w, http.StatusInternalServerError, api.CodeInternal, "Milli couldn't check the sign-in: its log says why.")
		return
	}
	// No expiry: the cookie ends with the browser. The server ends the session sooner when
	// it goes unused or no page has it open.
	secure := overHTTPS(r)
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName(secure),
		Value:    id,
		Path:     "/",
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteStrictMode,
	})
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNoContent)
}

// logOut is DELETE /session: Log out. The session ends on the server; the browser keeps
// its (now useless) cookie, so the sign-in screen can still say "You logged out", until
// the next sign-in replaces it or the browser closes.
func (s *Server) logOut(w http.ResponseWriter, r *http.Request) {
	if s.cfg.Auth != nil {
		s.cfg.Auth.LogOut(sessionCookie(r))
	}
	w.WriteHeader(http.StatusNoContent)
}

// sessionActive is POST /session/active: the page reports typing, clicking or scrolling,
// which keeps the session from being signed out as unused.
func (s *Server) sessionActive(w http.ResponseWriter, r *http.Request) {
	if s.cfg.Auth == nil {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if !s.cfg.Auth.Active(sessionCookie(r)) {
		writeError(w, http.StatusUnauthorized, api.CodeSignIn, signInMessage)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// sessionCookieName is the session cookie's name over HTTPS or plain HTTP.
func sessionCookieName(secure bool) string {
	if secure {
		return api.SessionCookie
	}
	return api.SessionCookieHTTP
}

// sessionCookie is the session id the browser sent ("" when none): over HTTPS only the
// __Host- one, which nothing else can have set.
func sessionCookie(r *http.Request) string {
	if c, err := r.Cookie(sessionCookieName(overHTTPS(r))); err == nil {
		return c.Value
	}
	return ""
}

// clientIP is the address the request came from, for "signed in from …" and the log. Behind
// a reverse proxy on this machine it's the one the proxy adds at the end of X-Forwarded-For
// (Caddy does; nginx with `$proxy_add_x_forwarded_for`): earlier entries, and X-Real-IP
// when the proxy passes on what the browser sent, could be made up. From anywhere else the
// headers are ignored.
func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	if ip := net.ParseIP(host); ip == nil || !ip.IsLoopback() {
		return host
	}
	if fwd := r.Header.Values("X-Forwarded-For"); len(fwd) > 0 {
		parts := strings.Split(fwd[len(fwd)-1], ",")
		if ip := net.ParseIP(strings.TrimSpace(parts[len(parts)-1])); ip != nil {
			return ip.String()
		}
	}
	if ip := net.ParseIP(strings.TrimSpace(r.Header.Get("X-Real-IP"))); ip != nil {
		return ip.String()
	}
	return host
}
