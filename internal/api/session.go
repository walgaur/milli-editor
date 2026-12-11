package api

import "time"

// The cookie that carries the signed-in session's id in public mode (HttpOnly,
// SameSite=Strict; it ends with the browser). The server keeps only its hash.
//   - SessionCookie, over HTTPS: also Secure (never sent over plain HTTP), and its __Host-
//     prefix makes browsers refuse a cookie of that name set by another subdomain or for
//     another path, so the real one can't be shadowed.
//   - SessionCookieHTTP, over plain HTTP (HTTPS is up to whoever runs Milli).
const (
	SessionCookie     = "__Host-milli_session"
	SessionCookieHTTP = "milli_session"
)

// The modes (SessionStatus.Mode): who may use Milli.
const (
	// ModePrivate: the link with the access token opens Milli.
	ModePrivate = "private"
	// ModePublic: a password (and a TOTP code, when it's on) opens Milli; for a Milli
	// reachable from the internet behind a reverse proxy with HTTPS.
	ModePublic = "public"
)

// SessionStatus is GET /session (answered without signing in): the mode, and in public
// mode what signing in needs and whether this browser is signed in.
type SessionStatus struct {
	Mode     string `json:"mode"`
	SignedIn bool   `json:"signedIn"`
	// TOTP: signing in also asks for a code from an authenticator app (public mode).
	TOTP bool `json:"totp,omitempty"`
	// SignOutAfter is how many minutes without use sign this browser out (public mode,
	// signed in).
	SignOutAfter int `json:"signOutAfter,omitempty"`
	// Ended says why this browser was signed out, when it was and Milli still knows.
	Ended *SessionEnded `json:"ended,omitempty"`
}

// SessionEnded is how a browser's session ended.
type SessionEnded struct {
	// Reason: "elsewhere" (signed in somewhere else), "idle" (unused too long), "logout",
	// "closed" (no page had it open), "command" (`milli signout`), "password" or "totp"
	// (changed from the command line).
	Reason string    `json:"reason"`
	At     time.Time `json:"at"`
	IP     string    `json:"ip,omitempty"` // "elsewhere": where the new sign-in came from
}

// SignInRequest is the body of POST /session: signing in, in public mode.
type SignInRequest struct {
	Password string `json:"password"`
	Code     string `json:"code,omitempty"`
}
