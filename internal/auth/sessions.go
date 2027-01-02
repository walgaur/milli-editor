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

	"milli/internal/api"
	"milli/internal/settings"
)

// Sessions is Milli's one signed-in browser. Signing in (the password, or none when Milli
// was set up without one) starts a session. While another
// browser's session is still active, signing in asks first: SignIn hands out a ticket,
// and TakeOver with it ends the other session (whose page is told where the new one came
// from) and starts this one. A session ends when:
//   - the last page with it open was closed (PageClosed), and none opened it again for
//     ClosedAfter;
//   - the last page with it open lost its connection, and none came back for the sign-out
//     time (droppedAfter without a password): what was typed meanwhile is still only there;
//   - with a password, it goes unused (no typing, clicking or scrolling reported) for the
//     sign-out time set in Settings;
//   - the page logs out, or `milli signout` or `milli password set` signs everyone out
//     (login.toml's sign-out mark).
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
	droppedAfter time.Duration // without a password; the sign-out time with one
	limit        *limiter      // password checks (limit.go)

	mu   sync.Mutex
	file settings.SessionFile
	live *live // the current session's context and pages (nil when nobody is signed in)
	// saved is the LastActive last written to session.toml (activity is saved at most
	// once per activitySave).
	saved time.Time
	// saveMu orders the writes of session.toml; seq numbers each copy taken (under mu) and
	// written the last written, so an older copy never lands over a newer one, also when
	// it's written after mu is let go (Active).
	saveMu  sync.Mutex
	seq     uint64
	written uint64
	// ticket is a sign-in waiting for "open it here?" (nil when none): only the newest.
	ticket *ticket
}

// ticket is a sign-in that passed the checks while another session was active: TakeOver
// with its id, before it expires, starts the session.
type ticket struct {
	idHash  string
	expires time.Time
	login   settings.Login // as checked: a change since (a new password) voids the ticket
}

// live is what only the running server knows about the current session.
type live struct {
	ctx    context.Context
	cancel context.CancelFunc
	pages  int         // event streams open with this session
	closed *time.Timer // ends the session once no page has had it for a while
	// streams are the event streams open by page, closing the pages that said they're being
	// closed while theirs was still open, and dropped the last page to go, if it didn't say
	// so (its word may still be on the way).
	streams map[string]int
	closing map[string]bool
	dropped string
}

const (
	// ClosedAfter: a session whose last page was closed ends after this. Long enough for a
	// reload.
	ClosedAfter = time.Minute
	// droppedAfter: without a password, a session whose last page lost its connection (or
	// whose browser crashed) ends after this. With one, it's the sign-out time.
	droppedAfter = 30 * time.Minute
	// restartGrace is how long a page has to open the session after Milli starts, to come
	// back after Milli (or the machine) restarted.
	restartGrace = 5 * time.Minute
	// activitySave: activity is written to session.toml at most this often.
	activitySave = time.Minute
	// checkEvery: sessions are checked this often for the sign-out time and `milli
	// signout`, so open connections close without waiting for a request.
	checkEvery = 5 * time.Second
	// sessionIDBytes is the size of a session id, and of a ticket (only the browser has it).
	sessionIDBytes = 32
	// TicketExpires: "open it here?" must be answered within this.
	TicketExpires = time.Minute
)

// Errors from SignIn and TakeOver.
var (
	ErrWrongSignIn   = errors.New("wrong password")
	ErrNotSetUp      = errors.New("milli isn't set up: run `milli setup`")
	ErrTicketExpired = errors.New("that took too long: sign in again")
)

// SignInResult is a sign-in that passed the checks: either signed in (Cookie, the new
// session's id), or another browser's session is still active and Ticket confirms taking
// it over (TakeOver).
type SignInResult struct {
	Cookie string
	Ticket string
	Other  Other
}

// Other is the session that's active elsewhere: where it signed in from, and when.
type Other struct {
	IP    string
	Since time.Time
}

// NewSessions loads the signed-in session (if any) from session.toml.
func NewSessions(store *settings.Store, signOutAfter func() time.Duration, log *slog.Logger) (*Sessions, error) {
	return newSessions(store, signOutAfter, log, time.Now, ClosedAfter, droppedAfter, restartGrace)
}

func newSessions(store *settings.Store, signOutAfter func() time.Duration, log *slog.Logger,
	now func() time.Time, closedAfter, droppedAfter, grace time.Duration) (*Sessions, error) {
	f, err := store.Session()
	if err != nil {
		return nil, err
	}
	s := &Sessions{store: store, signOutAfter: signOutAfter, log: log, now: now, closedAfter: closedAfter,
		droppedAfter: droppedAfter, limit: newLimiter(), file: f}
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
	s.live = &live{ctx: ctx, cancel: cancel, streams: map[string]int{}, closing: map[string]bool{}}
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
			s.endLocked(api.SignedOutClosed, "")
		}
	})
}

// endLocked ends the current session, saying why (and, for a newer sign-in, from where).
func (s *Sessions) endLocked(reason api.SignedOutReason, ip string) {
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
	s.writeSession(s.snapshotLocked())
}

// sessionCopy is session.toml as it is to be written, and its place among the saves.
type sessionCopy struct {
	file settings.SessionFile
	seq  uint64
}

// snapshotLocked takes a copy of the session file to write.
func (s *Sessions) snapshotLocked() sessionCopy {
	s.seq++
	f := s.file
	if f.Current != nil {
		cur := *f.Current
		f.Current = &cur
		s.saved = cur.LastActive
	}
	return sessionCopy{file: f, seq: s.seq}
}

// writeSession writes a copy, unless a newer one was written meanwhile.
func (s *Sessions) writeSession(c sessionCopy) {
	s.saveMu.Lock()
	defer s.saveMu.Unlock()
	if c.seq <= s.written {
		return
	}
	if err := s.store.SaveSession(c.file); err != nil {
		s.log.Warn("couldn't save the session", "err", err)
		return
	}
	s.written = c.seq
}

// expireLocked ends the current session if it should end: signed out from the command line
// (or by a new password) since it started, or, with a password, unused for too long.
func (s *Sessions) expireLocked() {
	cur := s.file.Current
	if cur == nil {
		return
	}
	l, err := s.store.Login()
	if err == nil && l.SignOut != nil && signedOutSince(cur, l.SignOut) {
		s.endLocked(l.SignOut.Reason, "")
		return
	}
	// Without a password anyone can sign in again at once: signing out unused protects
	// nothing. (When login.toml can't be read, it might have one.)
	hasPassword := err != nil || l.Password != nil
	if hasPassword && s.now().Sub(cur.LastActive) > s.signOutAfter() {
		s.endLocked(api.SignedOutIdle, "")
	}
}

// signedOutSince: the sign-out mark wasn't there yet when the session started. The two are
// told apart, not their times compared: the computer's clock may have been set in between.
func signedOutSince(cur *settings.Session, mark *settings.SignOutMark) bool {
	if cur.SignOut == "" { // from an older Milli, which didn't write it down
		return mark.At.After(cur.Started)
	}
	return cur.SignOut != mark.ID()
}

// SignIn checks the password (none when Milli was set up without one: whatever is typed
// is fine). cookie is the session id the browser already has ("" when none). When another
// browser's session is still active, the result has a Ticket for TakeOver instead of a
// session: the person is asked first.
func (s *Sessions) SignIn(password, ip, cookie string) (SignInResult, error) {
	login, err := s.store.Login()
	if err != nil {
		return SignInResult{}, err
	}
	if !login.SetUp() {
		return SignInResult{}, ErrNotSetUp
	}
	passwordOK := true
	if login.Password != nil {
		// Slow on purpose (the password hash), so limited (limit.go); done before taking
		// the lock.
		if wait := s.limit.wait(ip, s.now()); wait > 0 {
			return SignInResult{}, &TooManyAttemptsError{RetryAfter: wait}
		}
		release, ok := s.limit.turn()
		if !ok {
			return SignInResult{}, &TooManyAttemptsError{RetryAfter: checkWait}
		}
		// Again: others from this address may have been checked while this one waited.
		if wait := s.limit.try(ip, s.now()); wait > 0 {
			release()
			return SignInResult{}, &TooManyAttemptsError{RetryAfter: wait}
		}
		passwordOK = VerifyPassword(login.Password, password)
		release()
		if passwordOK {
			s.limit.succeeded(ip)
		}
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	// The password or the sign-out mark may have changed while the password was being
	// checked (`milli password set` run because of a sign-in someone didn't expect): a
	// sign-in checked against the old ones must not outlive that change.
	if now, err := s.store.Login(); err != nil || !sameLogin(login, now) {
		s.log.Warn("sign-in refused: the password changed meanwhile", "ip", ip)
		return SignInResult{}, ErrWrongSignIn
	}
	if !passwordOK {
		s.log.Warn("sign-in failed: wrong password", "ip", ip)
		return SignInResult{}, ErrWrongSignIn
	}

	s.expireLocked()
	if cur := s.file.Current; cur != nil && !s.matchLocked(cookie) {
		id, err := newID()
		if err != nil {
			return SignInResult{}, err
		}
		s.ticket = &ticket{idHash: hashID(id), expires: s.now().Add(TicketExpires), login: login}
		s.log.Info("sign-in waits: Milli is active in another browser", "ip", ip)
		return SignInResult{Ticket: id, Other: Other{IP: cur.IP, Since: cur.Started}}, nil
	}
	cookie, err = s.startNewLocked(ip, login)
	return SignInResult{Cookie: cookie}, err
}

// TakeOver is "open it here": the sign-in that got the ticket ends the other session and
// starts its own. It returns the new session id.
func (s *Sessions) TakeOver(id, ip string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	t := s.ticket
	if t == nil || id == "" || !sameHash(hashID(id), t.idHash) || !s.now().Before(t.expires) {
		return "", ErrTicketExpired
	}
	s.ticket = nil
	// Checked against a password (or sign-out mark) that has changed since.
	if now, err := s.store.Login(); err != nil || !sameLogin(t.login, now) {
		return "", ErrTicketExpired
	}
	return s.startNewLocked(ip, t.login)
}

// startNewLocked ends the current session (signed in elsewhere: from ip) and starts a new
// one, returning its id.
func (s *Sessions) startNewLocked(ip string, login settings.Login) (string, error) {
	cookie, err := newID()
	if err != nil {
		return "", err
	}
	s.ticket = nil
	s.endLocked(api.SignedOutElsewhere, ip)
	now := s.now().UTC()
	s.file.Current = &settings.Session{IDHash: hashID(cookie), Started: now, LastActive: now, IP: ip, SignOut: login.SignOut.ID()}
	s.startLocked(s.closedAfter)
	s.saveLocked()
	s.log.Info("signed in", "ip", ip, "password", login.Password != nil)
	return cookie, nil
}

// newID is a new random session id or ticket.
func newID() (string, error) {
	id := make([]byte, sessionIDBytes)
	if _, err := rand.Read(id); err != nil {
		return "", fmt.Errorf("start a session: %w", err)
	}
	return hex.EncodeToString(id), nil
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

// Active records that the person using the session typed, clicked or scrolled. The time is
// written to session.toml at most every activitySave, after the lock is let go: a slow disk
// doesn't hold up the requests checking the session meanwhile.
func (s *Sessions) Active(cookie string) bool {
	s.mu.Lock()
	s.expireLocked()
	if !s.matchLocked(cookie) {
		s.mu.Unlock()
		return false
	}
	now := s.now().UTC()
	s.file.Current.LastActive = now
	var save *sessionCopy
	if now.Sub(s.saved) >= activitySave {
		c := s.snapshotLocked()
		save = &c
	}
	s.mu.Unlock()
	if save != nil {
		s.writeSession(*save)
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
	s.endLocked(api.SignedOutLogOut, "")
	return true
}

// Attach marks a page (by its id; "" for a stream that isn't a page's) as having the
// session open (its event stream) until release is called. Once no page has it open, the
// session ends after ClosedAfter if the last one was closed (PageClosed), and much later if
// its connection was lost.
func (s *Sessions) Attach(cookie, page string) (release func()) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.matchLocked(cookie) {
		return func() {}
	}
	l := s.live
	l.pages++
	l.streams[page]++
	l.dropped = ""
	if l.closed != nil {
		l.closed.Stop()
		l.closed = nil
	}
	var once sync.Once
	return func() {
		once.Do(func() {
			s.mu.Lock()
			defer s.mu.Unlock()
			l.pages--
			closed := page == "" || l.closing[page]
			if l.streams[page]--; l.streams[page] == 0 {
				delete(l.streams, page)
				delete(l.closing, page)
			}
			switch {
			case l.pages > 0 || s.live != l:
			case closed:
				s.armLocked(s.closedAfter)
			default:
				l.dropped = page
				s.armLocked(s.droppedWaitLocked())
			}
		})
	}
}

// PageClosed: the page says it's being closed or reloaded, before or after its event
// stream ends.
func (s *Sessions) PageClosed(cookie, page string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if page == "" || !s.matchLocked(cookie) {
		return
	}
	l := s.live
	switch {
	case l.streams[page] > 0:
		l.closing[page] = true
	case l.dropped == page:
		l.dropped = ""
		s.armLocked(s.closedAfter)
	}
}

// droppedWaitLocked is how long the session waits for a page that lost its connection.
func (s *Sessions) droppedWaitLocked() time.Duration {
	// When login.toml can't be read, it might have a password.
	if l, err := s.store.Login(); err != nil || l.Password != nil {
		return s.signOutAfter()
	}
	return s.droppedAfter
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
// leave a session started now in place: same password (or none), same sign-out mark.
func sameLogin(a, b settings.Login) bool {
	samePassword := a.NoPassword == b.NoPassword && (a.Password == nil) == (b.Password == nil) &&
		(a.Password == nil || *a.Password == *b.Password)
	return samePassword && a.SignOut.ID() == b.SignOut.ID()
}

func hashID(cookie string) string {
	sum := sha256.Sum256([]byte(cookie))
	return hex.EncodeToString(sum[:])
}

func sameHash(a, b string) bool { return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1 }

// NeedsPassword says whether signing in asks for a password (false when Milli was set up
// without one, or login.toml can't be read).
func (s *Sessions) NeedsPassword() bool {
	l, err := s.store.Login()
	return err == nil && l.Password != nil
}

// SignOutAfter is how long a session may go unused (with a password).
func (s *Sessions) SignOutAfter() time.Duration { return s.signOutAfter() }
