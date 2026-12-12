package settings

import (
	"time"
)

// Signing in lives in two files, each written by one side only, so neither overwrites the
// other's change:
//
//   - login.toml (written by the CLI: `milli setup`, `milli password set`, `milli totp
//     on|off`, `milli signout`): the password's hash (or that there is none), the TOTP key,
//     and when everyone was last signed out from the command line. The server only reads
//     it. Milli doesn't start until it exists (`milli setup`).
//   - session.toml (written by the server): the one signed-in session, how the one before
//     it ended (for the page that had it), and the last TOTP code used.
//
// Both are readable by this user only (0600), like every file here.

const (
	loginFile   = "login.toml"
	sessionFile = "session.toml"
)

// Login is login.toml: what signing in checks.
type Login struct {
	Password *PasswordHash `toml:"password,omitempty"`
	// NoPassword: set up without a password (signing in is pressing Sign in). TOTP can't be
	// on then.
	NoPassword bool     `toml:"no_password,omitempty"`
	TOTP       *TOTPKey `toml:"totp,omitempty"`
	// SignOut ends every session started before it: set whenever the password or the TOTP
	// changes, and by `milli signout`.
	SignOut *SignOutMark `toml:"sign_out,omitempty"`
}

// SetUp reports whether `milli setup` (or `milli password set`) has run: there is a
// password, or there is deliberately none.
func (l Login) SetUp() bool { return l.Password != nil || l.NoPassword }

// PasswordHash is a password stored as a slow, salted hash (the password itself is never
// kept). Algorithm names how: "pbkdf2-sha256".
type PasswordHash struct {
	Algorithm  string `toml:"algorithm"`
	Iterations int    `toml:"iterations"`
	Salt       string `toml:"salt"` // base64
	Hash       string `toml:"hash"` // base64
}

// TOTPKey is the shared secret of the authenticator app's codes (RFC 6238, SHA-1, 6 digits,
// 30 seconds).
type TOTPKey struct {
	Secret string `toml:"secret"` // base32, as typed into an app
}

// SignOutMark says when (and why) every session was ended from the command line.
type SignOutMark struct {
	At     time.Time `toml:"at"`
	Reason string    `toml:"reason"` // one of the SignedOut… reasons
}

// Why a session ended (Ended.Reason, SignOutMark.Reason); the page explains each.
const (
	SignedOutElsewhere = "elsewhere" // a newer sign-in replaced it
	SignedOutIdle      = "idle"      // unused for longer than the setting allows
	SignedOutLogOut    = "logout"    // Log out on the page
	SignedOutClosed    = "closed"    // no page had it open for a while
	SignedOutCommand   = "command"   // `milli signout`
	SignedOutPassword  = "password"  // the password changed
	SignedOutTOTP      = "totp"      // TOTP was turned on (again) or off
)

// SessionFile is session.toml.
type SessionFile struct {
	Current *Session `toml:"current,omitempty"`
	// Ended is how the session before Current (or the last one) ended, so the page that
	// had it can say why it was signed out.
	Ended *Ended `toml:"ended,omitempty"`
	// TOTPStep is the time step of the last TOTP code accepted: a code is never accepted
	// twice.
	TOTPStep int64 `toml:"totp_step,omitempty"`
}

// Session is the one signed-in browser. Its id is only in the browser's cookie: the file
// keeps its SHA-256.
type Session struct {
	IDHash     string    `toml:"id_hash"`
	Started    time.Time `toml:"started"`
	LastActive time.Time `toml:"last_active"`
	IP         string    `toml:"ip"`
}

// Ended is how a session ended.
type Ended struct {
	IDHash string    `toml:"id_hash"`
	Reason string    `toml:"reason"`
	At     time.Time `toml:"at"`
	IP     string    `toml:"ip,omitempty"` // for SignedOutElsewhere: where the new sign-in came from
}

// Login reads login.toml (empty when there is none). It is parsed again only when it
// changed on disk, so the CLI's changes apply to a running server at once.
func (s *Store) Login() (Login, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if st, exists := s.statFile(loginFile); exists {
		if l, ok := s.login.get(st); ok {
			return l, nil
		}
	}
	var l Login
	st, err := s.read(loginFile, &l)
	if err != nil {
		return Login{}, err
	}
	if st != (stamp{}) {
		s.login.set(st, l)
	}
	return l, nil
}

// UpdateLogin changes login.toml through fn and saves it. An error from fn leaves the file
// as it was.
func (s *Store) UpdateLogin(fn func(*Login) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	var l Login
	if _, err := s.read(loginFile, &l); err != nil {
		return err
	}
	if err := fn(&l); err != nil {
		return err
	}
	_, st, err := s.write(loginFile, l)
	if err == nil {
		s.login.set(st, l)
	}
	return err
}

// Session reads session.toml (empty when there is none).
func (s *Store) Session() (SessionFile, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var f SessionFile
	_, err := s.read(sessionFile, &f)
	return f, err
}

// SaveSession writes session.toml.
func (s *Store) SaveSession(f SessionFile) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, _, err := s.write(sessionFile, f)
	return err
}
