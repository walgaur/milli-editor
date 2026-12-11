package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"milli/internal/settings"
)

// Sessions is public mode's one signed-in browser. Signing in (password, and a TOTP code
// when it's set up) starts a session and ends the one before it: the newest sign-in wins,
// and the page that had the old one is told where the new one came from. A session ends
// when:
//   - it goes unused (no typing, clicking or scrolling reported) for the sign-out time
//     set in Settings;
//   - no page has it open for ClosedAfter (the tab or the browser was closed);
//   - the page logs out, or `milli signout`, `milli password set` or `milli totp …` signs
//     everyone out (login.toml's sign-out mark).
//
// It survives a restart of Milli: session.toml keeps it. When it ends, the context it
// gave (Check) is cancelled, which closes its event stream and terminals at once.
type Sessions struct {
	store *settings.Store
	// signOutAfter is how long a session may go unused (read from the settings each time).
	signOutAfter func() time.Duration
	log          *slog.Logger
	now          func() time.Time
	closedAfter  time.Duration

	mu   sync.Mutex
	file settings.SessionFile
	live *live // the current session's context and pages (nil when nobody is signed in)
	// saved is the LastActive last written to session.toml (activity is saved at most
	// once per activitySave).
	saved time.Time
}

// live is what only the running server knows about the current session.
type live struct {
	ctx    context.Context
	cancel context.CancelFunc
	pages  int         // event streams open with this session
	closed *time.Timer // ends the session once no page has had it for a while
}

const (
	// ClosedAfter: a session no page has open for this long ends (the tab or the browser
	// was closed). Long enough for a reload, a network blip or Milli restarting.
	ClosedAfter = time.Minute
	// restartGrace is ClosedAfter right after Milli starts, so the page has time to come
	// back after Milli (or the machine) restarted.
	restartGrace = 5 * time.Minute
	// activitySave: activity is written to session.toml at most this often.
	activitySave = time.Minute
	// checkEvery: sessions are checked this often for the sign-out time and `milli
	// signout`, so open connections close without waiting for a request.
	checkEvery = 5 * time.Second
	// sessionIDBytes is the size of a session id (only the browser has it).
	sessionIDBytes = 32
)

// Errors from SignIn.
var (
	ErrWrongSignIn = errors.New("wrong password or code")
	ErrNotSetUp    = errors.New("public mode isn't set up: run `milli config set mode public`")
)

// NewSessions loads the signed-in session (if any) from session.toml.
func NewSessions(store *settings.Store, signOutAfter func() time.Duration, log *slog.Logger) (*Sessions, error) {
	return newSessions(store, signOutAfter, log, time.Now, ClosedAfter, restartGrace)
}

func newSessions(store *settings.Store, signOutAfter func() time.Duration, log *slog.Logger,
	now func() time.Time, closedAfter, grace time.Duration) (*Sessions, error) {
	f, err := store.Session()
	if err != nil {
		return nil, err
	}
	s := &Sessions{store: store, signOutAfter: signOutAfter, log: log, now: now, closedAfter: closedAfter, file: f}
	if f.Current != nil {
		s.saved = f.Current.LastActive
		s.startLocked(grace)
	}
	return s, nil
}

// Run checks the session every few seconds until ctx ends, so one that should end (unused,
// or signed out from the command line) ends without waiting for the next request.
func (s *Sessions) Run(ctx context.Context) {
	t := time.NewTicker(checkEvery)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			s.mu.Lock()
			s.expireLocked()
			s.mu.Unlock()
		}
	}
}

// startLocked gives the current session its context and starts waiting for a page.
func (s *Sessions) startLocked(wait time.Duration) {
	ctx, cancel := context.WithCancel(context.Background())
	s.live = &live{ctx: ctx, cancel: cancel}
	s.armLocked(wait)
}

// armLocked ends the current session after wait unless a page opens it meanwhile.
func (s *Sessions) armLocked(wait time.Duration) {
	l := s.live
	if l.closed != nil {
		l.closed.Stop()
	}
	l.closed = time.AfterFunc(wait, func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.live == l && l.pages == 0 {
			s.endLocked(settings.SignedOutClosed, "")
		}
	})
}

// endLocked ends the current session, saying why (and, for a newer sign-in, from where).
func (s *Sessions) endLocked(reason, ip string) {
	if s.file.Current == nil {
		return
	}
	s.file.Ended = &settings.Ended{IDHash: s.file.Current.IDHash, Reason: reason, At: s.now().UTC(), IP: ip}
	s.file.Current = nil
	if s.live != nil {
		s.live.cancel()
		if s.live.closed != nil {
			s.live.closed.Stop()
		}
		s.live = nil
	}
	s.saveLocked()
	s.log.Info("signed out", "reason", reason)
}

func (s *Sessions) saveLocked() {
	if err := s.store.SaveSession(s.file); err != nil {
		s.log.Warn("couldn't save the session", "err", err)
	}
	if s.file.Current != nil {
		s.saved = s.file.Current.LastActive
	}
}

// expireLocked ends the current session if it should end: unused for too long, or signed
// out from the command line (or by a new password or TOTP) since it started.
func (s *Sessions) expireLocked() {
	cur := s.file.Current
	if cur == nil {
		return
	}
	if l, err := s.store.Login(); err == nil && l.SignOut != nil && l.SignOut.At.After(cur.Started) {
		s.endLocked(l.SignOut.Reason, "")
		return
	}
	if s.now().Sub(cur.LastActive) > s.signOutAfter() {
		s.endLocked(settings.SignedOutIdle, "")
	}
}

// SignIn checks the password (and the TOTP code, when TOTP is on) and starts a new
// session, ending the one before. It returns the session id for the browser's cookie.
func (s *Sessions) SignIn(password, code, ip string) (string, error) {
	login, err := s.store.Login()
	if err != nil {
		return "", err
	}
	if login.Password == nil {
		return "", ErrNotSetUp
	}
	// Slow on purpose (the password hash); done before taking the lock.
	passwordOK := VerifyPassword(login.Password, password)

	s.mu.Lock()
	defer s.mu.Unlock()
	// The password, the TOTP or the sign-out mark may have changed while the password was
	// being checked (`milli password set` run because of a sign-in someone didn't expect):
	// a sign-in checked against the old ones must not outlive that change.
	if now, err := s.store.Login(); err != nil || !sameLogin(login, now) {
		s.log.Warn("sign-in refused: the password or TOTP changed meanwhile", "ip", ip)
		return "", ErrWrongSignIn
	}
	codeOK, step := true, int64(0)
	if login.TOTP != nil {
		step, codeOK = VerifyTOTP(login.TOTP, code, s.now(), s.file.TOTPStep)
	}
	if !passwordOK || !codeOK {
		s.log.Warn("sign-in failed: wrong password or code", "ip", ip)
		return "", ErrWrongSignIn
	}

	id := make([]byte, sessionIDBytes)
	if _, err := rand.Read(id); err != nil {
		return "", fmt.Errorf("start a session: %w", err)
	}
	cookie := hex.EncodeToString(id)
	s.endLocked(settings.SignedOutElsewhere, ip)
	now := s.now().UTC()
	s.file.Current = &settings.Session{IDHash: hashID(cookie), Started: now, LastActive: now, IP: ip}
	if login.TOTP != nil {
		s.file.TOTPStep = step
	}
	s.startLocked(s.closedAfter)
	s.saveLocked()
	s.log.Info("signed in", "ip", ip)
	return cookie, nil
}

// Check returns the context of the session the cookie names, cancelled when it ends; ok
// is false when it isn't the signed-in session. ended then says how the session the cookie
// had ended, when the server still knows (nil otherwise).
func (s *Sessions) Check(cookie string) (ctx context.Context, ok bool, ended *settings.Ended) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.expireLocked()
	if s.matchLocked(cookie) {
		return s.live.ctx, true, nil
	}
	if e := s.file.Ended; e != nil && cookie != "" && sameHash(hashID(cookie), e.IDHash) {
		copied := *e
		return nil, false, &copied
	}
	return nil, false, nil
}

// matchLocked reports whether cookie is the current session's id.
func (s *Sessions) matchLocked(cookie string) bool {
	return cookie != "" && s.file.Current != nil && s.live != nil && sameHash(hashID(cookie), s.file.Current.IDHash)
}

// Active records that the person using the session typed, clicked or scrolled.
func (s *Sessions) Active(cookie string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.expireLocked()
	if !s.matchLocked(cookie) {
		return false
	}
	now := s.now().UTC()
	s.file.Current.LastActive = now
	if now.Sub(s.saved) >= activitySave {
		s.saveLocked()
	}
	return true
}

// LogOut ends the session the cookie names (Log out on the page).
func (s *Sessions) LogOut(cookie string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.matchLocked(cookie) {
		return false
	}
	s.endLocked(settings.SignedOutLogOut, "")
	return true
}

// Attach marks a page as having the session open (its event stream) until release is
// called; a session no page has open ends after ClosedAfter.
func (s *Sessions) Attach(cookie string) (release func()) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.matchLocked(cookie) {
		return func() {}
	}
	l := s.live
	l.pages++
	if l.closed != nil {
		l.closed.Stop()
		l.closed = nil
	}
	var once sync.Once
	return func() {
		once.Do(func() {
			s.mu.Lock()
			defer s.mu.Unlock()
			if l.pages--; l.pages == 0 && s.live == l {
				s.armLocked(s.closedAfter)
			}
		})
	}
}

// Close cancels the current session's context (the server is stopping); the session
// itself stays in session.toml for when Milli starts again.
func (s *Sessions) Close() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.live != nil {
		if s.live.closed != nil {
			s.live.closed.Stop()
		}
		s.live.cancel()
	}
	if s.file.Current != nil && !s.file.Current.LastActive.Equal(s.saved) {
		s.saveLocked()
	}
}

// sameLogin reports whether two reads of login.toml would check a sign-in the same way and
// leave a session started now in place: same password, same TOTP key, same sign-out mark.
func sameLogin(a, b settings.Login) bool {
	samePassword := (a.Password == nil) == (b.Password == nil) && (a.Password == nil || *a.Password == *b.Password)
	sameTOTP := (a.TOTP == nil) == (b.TOTP == nil) && (a.TOTP == nil || *a.TOTP == *b.TOTP)
	sameMark := (a.SignOut == nil) == (b.SignOut == nil) &&
		(a.SignOut == nil || (a.SignOut.At.Equal(b.SignOut.At) && a.SignOut.Reason == b.SignOut.Reason))
	return samePassword && sameTOTP && sameMark
}

func hashID(cookie string) string {
	sum := sha256.Sum256([]byte(cookie))
	return hex.EncodeToString(sum[:])
}

func sameHash(a, b string) bool { return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1 }

// NeedsCode reports whether signing in asks for a TOTP code (TOTP is set up).
func (s *Sessions) NeedsCode() bool {
	l, err := s.store.Login()
	return err == nil && l.TOTP != nil
}

// SignOutAfter is how long a session may go unused.
func (s *Sessions) SignOutAfter() time.Duration { return s.signOutAfter() }
