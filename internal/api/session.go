package api

import "time"

// The cookie that carries the signed-in session's id (HttpOnly,
// SameSite=Strict; it ends with the browser). The server keeps only its hash.
//   - SessionCookie, over HTTPS: also Secure (never sent over plain HTTP), and its __Host-
//     prefix makes browsers refuse a cookie of that name set by another subdomain or for
//     another path, so the real one can't be shadowed.
//   - SessionCookieHTTP, over plain HTTP (HTTPS is up to whoever runs Milli).
const (
	SessionCookie     = "__Host-milli_session"
	SessionCookieHTTP = "milli_session"
)

// SessionStatus is GET /session (answered without signing in): what signing in needs and
// whether this browser is signed in.
type SessionStatus struct {
	SignedIn bool `json:"signedIn"`
	// Password: Milli has a password (without one, Sign in alone signs in).
	Password bool `json:"password"`
	// TOTP: signing in also asks for a code from an authenticator app.
	TOTP bool `json:"totp,omitempty"`
	// SignOutAfter is how many minutes without use sign this browser out (signed in, with a
	// password; 0 = never).
	SignOutAfter int `json:"signOutAfter,omitempty"`
	// Ended says why this browser was signed out, when it was and Milli still knows.
	Ended *SessionEnded `json:"ended,omitempty"`
}

// SessionEnded is how a browser's session ended.
type SessionEnded struct {
	// Reason: "elsewhere" (opened in another browser), "idle" (unused too long), "logout",
	// "closed" (no page had it open), "command" (`milli signout`), "password" or "totp"
	// (changed from the command line).
	Reason string    `json:"reason"`
	At     time.Time `json:"at"`
	IP     string    `json:"ip,omitempty"` // "elsewhere": where the new sign-in came from
}

// SignInRequest is the body of POST /session: signing in.
type SignInRequest struct {
	Password string `json:"password"`
	Code     string `json:"code,omitempty"`
}

// SignInResult answers POST /session: signed in (the cookie is set), or Milli is active in
// another browser and TakeOver asks "open it here?".
type SignInResult struct {
	SignedIn bool      `json:"signedIn"`
	TakeOver *TakeOver `json:"takeOver,omitempty"`
}

// TakeOver is the other browser's session, and the ticket that opens Milli here instead:
// POST /session/takeover with it, within a minute, ends the other session.
type TakeOver struct {
	Ticket string    `json:"ticket"`
	IP     string    `json:"ip"`    // where the other browser signed in from
	Since  time.Time `json:"since"` // when it signed in
}

// TakeOverRequest is the body of POST /session/takeover.
type TakeOverRequest struct {
	Ticket string `json:"ticket"`
}
