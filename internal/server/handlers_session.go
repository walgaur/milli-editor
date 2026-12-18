package server

import (
	"errors"
	"fmt"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"milli/internal/api"
	"milli/internal/auth"
)

// Signing in (Config.Auth). These answer without a session; the rest of the API needs
// one (requireAuth).

// sessionStatus is GET /session: what signing in needs, whether this browser is signed in,
// and why it was signed out.
func (s *Server) sessionStatus(w http.ResponseWriter, r *http.Request) {
	var st api.SessionStatus
	st.Password = s.cfg.Auth.NeedsPassword()
	_, ok, ended := s.cfg.Auth.Check(sessionCookie(r))
	st.SignedIn = ok
	if ok && st.Password {
		st.SignOutAfter = int(s.cfg.Auth.SignOutAfter().Minutes())
	}
	if ended != nil {
		st.Ended = &api.SessionEnded{Reason: ended.Reason, At: ended.At, IP: ended.IP}
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, st)
}

// signIn is POST /session: the password starts a session, or, while another browser's
// session is active, gets a ticket to take it over (takeOver). HTTPS is up to whoever runs
// Milli (a reverse proxy in front); over it, the cookie is HTTPS-only too.
func (s *Server) signIn(w http.ResponseWriter, r *http.Request) {
	var req api.SignInRequest
	if err := decode(w, r, maxSmallBody, &req); err != nil {
		writeErr(w, err)
		return
	}
	res, err := s.cfg.Auth.SignIn(req.Password, clientIP(r), sessionCookie(r))
	if s.signInFailed(w, err) {
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	if res.Cookie == "" {
		writeJSON(w, http.StatusOK, api.SignInResult{TakeOver: &api.TakeOver{
			Ticket: res.Ticket, IP: res.Other.IP, Since: res.Other.Since,
		}})
		return
	}
	setSessionCookie(w, r, res.Cookie)
	writeJSON(w, http.StatusOK, api.SignInResult{SignedIn: true})
}

// takeOver is POST /session/takeover: "open it here" after signIn's question. The other
// browser's session ends; this one starts.
func (s *Server) takeOver(w http.ResponseWriter, r *http.Request) {
	var req api.TakeOverRequest
	if err := decode(w, r, maxSmallBody, &req); err != nil {
		writeErr(w, err)
		return
	}
	cookie, err := s.cfg.Auth.TakeOver(req.Ticket, clientIP(r))
	if s.signInFailed(w, err) {
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	setSessionCookie(w, r, cookie)
	writeJSON(w, http.StatusOK, api.SignInResult{SignedIn: true})
}

// signInFailed answers a failed sign-in (false when err is nil). An unexpected error
// (login.toml can't be read, say) stays in the log: its message could quote the file, and
// this answers people who aren't signed in.
func (s *Server) signInFailed(w http.ResponseWriter, err error) bool {
	switch {
	case err == nil:
		return false
	case errors.Is(err, auth.ErrTooManyAttempts):
		retry := time.Second
		if e, ok := errors.AsType[*auth.TooManyAttemptsError](err); ok {
			retry = max(e.RetryAfter.Round(time.Second), time.Second)
		}
		w.Header().Set("Retry-After", strconv.Itoa(int(retry.Seconds())))
		writeError(w, http.StatusTooManyRequests, api.CodeTooMany,
			fmt.Sprintf("Too many sign-in attempts. Try again in %s.", retry))
	case errors.Is(err, auth.ErrWrongSignIn), errors.Is(err, auth.ErrNotSetUp), errors.Is(err, auth.ErrTicketExpired):
		writeErr(w, err)
	default:
		s.cfg.Log.Error("sign-in failed", "err", err)
		writeError(w, http.StatusInternalServerError, api.CodeInternal, "Milli couldn't check the sign-in: its log says why.")
	}
	return true
}

// setSessionCookie gives the browser its session. No expiry: the cookie ends with the
// browser. The server ends the session sooner when no page has it open (or, with a
// password, it goes unused).
func setSessionCookie(w http.ResponseWriter, r *http.Request, id string) {
	secure := overHTTPS(r)
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName(secure),
		Value:    id,
		Path:     "/",
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteStrictMode,
	})
}

// logOut is DELETE /session: Log out. The session ends on the server; the browser keeps
// its (now useless) cookie, so the sign-in screen can still say "You logged out", until
// the next sign-in replaces it or the browser closes.
func (s *Server) logOut(w http.ResponseWriter, r *http.Request) {
	s.cfg.Auth.LogOut(sessionCookie(r))
	w.WriteHeader(http.StatusNoContent)
}

// sessionActive is POST /session/active: the page reports typing, clicking or scrolling,
// which keeps the session from being signed out as unused.
func (s *Server) sessionActive(w http.ResponseWriter, r *http.Request) {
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
