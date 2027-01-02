package settings

import (
	"time"

	"milli/internal/api"
)

// Signing in lives in two files, each written by one side only, so neither overwrites the
// other's change:
//
//   - login.toml (written by the CLI: `milli setup`, `milli password set`, `milli
//     signout`): the password's hash (or that there is none), and when everyone was last
//     signed out from the command line. The server only reads it. Milli doesn't start
//     until it exists (`milli setup`).
//   - session.toml (written by the server): the one signed-in session, and how the one
//     before it ended (for the page that had it).
//
// Both are readable by this user only (0600), like every file here.

const (
	loginFile   = "login.toml"
	sessionFile = "session.toml"
)

// Login is login.toml: what signing in checks.
type Login struct {
	Password *PasswordHash `toml:"password,omitempty"`
	// NoPassword: set up without a password (signing in is pressing Sign in).
	NoPassword bool `toml:"no_password,omitempty"`
	// SignOut ends every session that started without it there: set whenever the password changes,
	// and by `milli signout`.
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

// SignOutMark says when (and why) every session was ended from the command line.
type SignOutMark struct {
	At     time.Time           `toml:"at"`
	Reason api.SignedOutReason `toml:"reason"`
}

// ID tells one mark from another; no mark has one too ("none").
func (m *SignOutMark) ID() string {
	if m == nil {
		return "none"
	}
	return m.At.UTC().Format(time.RFC3339Nano)
}

// SessionFile is session.toml.
type SessionFile struct {
	Current *Session `toml:"current,omitempty"`
	// Ended is how the session before Current (or the last one) ended, so the page that
	// had it can say why it was signed out.
	Ended *Ended `toml:"ended,omitempty"`
}

// Session is the one signed-in browser. Its id is only in the browser's cookie: the file
// keeps its SHA-256.
type Session struct {
	IDHash     string    `toml:"id_hash"`
	Started    time.Time `toml:"started"`
	LastActive time.Time `toml:"last_active"`
	IP         string    `toml:"ip"`
	// SignOut is login.toml's sign-out mark when the session started (SignOutMark.ID); ""
	// when an older Milli saved it.
	SignOut string `toml:"sign_out,omitempty"`
}

// Ended is how a session ended.
type Ended struct {
	IDHash string              `toml:"id_hash"`
	Reason api.SignedOutReason `toml:"reason"`
	At     time.Time           `toml:"at"`
	IP     string              `toml:"ip,omitempty"` // for api.SignedOutElsewhere: where the new sign-in came from
}

// Login reads login.toml (empty when there is none). It is parsed again only when it
// changed on disk, so the CLI's changes apply to a running server at once.
func (s *Store) Login() (Login, error) {
	s.loginMu.Lock()
	defer s.loginMu.Unlock()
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
	s.loginMu.Lock()
	defer s.loginMu.Unlock()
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
	s.sessionMu.Lock()
	defer s.sessionMu.Unlock()
	var f SessionFile
	_, err := s.read(sessionFile, &f)
	return f, err
}

// SaveSession writes session.toml.
func (s *Store) SaveSession(f SessionFile) error {
	s.sessionMu.Lock()
	defer s.sessionMu.Unlock()
	_, _, err := s.write(sessionFile, f)
	return err
}
