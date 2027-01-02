package auth

import (
	"io"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"milli/internal/api"
	"milli/internal/settings"
)

// Any password can be set and signed in with: no rules on length or characters.
func TestAnyPassword(t *testing.T) {
	for _, pw := range []string{"a", "1234", " ", "password", "пароль", "🙂", "tab\tinside", strings.Repeat("long ", 800)} {
		h, err := HashPassword(pw)
		if err != nil {
			t.Fatalf("HashPassword(%.20q): %v", pw, err)
		}
		if !VerifyPassword(h, pw) {
			t.Errorf("%.20q is refused", pw)
		}
		if VerifyPassword(h, pw+"x") {
			t.Errorf("%.20q: another password is accepted", pw)
		}
	}
}

func TestPasswordHash(t *testing.T) {
	h, err := HashPassword("Correct-Horse-9")
	if err != nil {
		t.Fatal(err)
	}
	if h.Algorithm != "pbkdf2-sha256" || h.Iterations != PasswordIterations || strings.Contains(h.Hash, "Horse") {
		t.Fatalf("hash = %+v", h)
	}
	if !VerifyPassword(h, "Correct-Horse-9") {
		t.Error("the right password is refused")
	}
	for _, wrong := range []string{"correct-horse-9", "Correct-Horse-9 ", ""} {
		if VerifyPassword(h, wrong) {
			t.Errorf("%q is accepted", wrong)
		}
	}
	h2, _ := HashPassword("Correct-Horse-9")
	if h2.Salt == h.Salt || h2.Hash == h.Hash {
		t.Error("two hashes of one password are the same: no random salt")
	}
	bad := *h
	bad.Algorithm = "md5"
	if VerifyPassword(&bad, "Correct-Horse-9") || VerifyPassword(nil, "x") {
		t.Error("a hash Milli can't read matches")
	}
}

// clock is a time that tests move by hand.
type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time      { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) add(d time.Duration) { c.mu.Lock(); c.t = c.t.Add(d); c.mu.Unlock() }
func discard() *slog.Logger          { return slog.New(slog.NewTextHandler(io.Discard, nil)) }
func thirtyMinutes() time.Duration   { return 30 * time.Minute }
func storeIn(t *testing.T) *settings.Store {
	t.Helper()
	s, err := settings.NewStore(t.TempDir(), t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

const testPassword = "Correct-Horse-9"

// setUp gives the store a password.
func setUp(t *testing.T, s *settings.Store) {
	t.Helper()
	h, err := HashPassword(testPassword)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.UpdateLogin(func(l *settings.Login) error { l.Password = h; return nil }); err != nil {
		t.Fatal(err)
	}
}

func newTestSessions(t *testing.T, s *settings.Store, c *clock, closedAfter time.Duration) *Sessions {
	t.Helper()
	ss, err := newSessions(s, thirtyMinutes, discard(), c.now, closedAfter, time.Hour, closedAfter)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(ss.Close)
	return ss
}

func signedIn(t *testing.T, ss *Sessions, cookie string) bool {
	t.Helper()
	_, ok, _ := ss.Check(cookie)
	return ok
}

// signInNow signs in where nobody else is signed in: a session at once.
func signInNow(t *testing.T, ss *Sessions, password, ip string) string {
	t.Helper()
	res, err := ss.SignIn(password, ip, "")
	if err != nil {
		t.Fatal(err)
	}
	if res.Cookie == "" {
		t.Fatalf("asked to take over instead of signing in: %+v", res)
	}
	return res.Cookie
}

func TestSignIn(t *testing.T) {
	store := storeIn(t)
	c := &clock{t: time.Unix(1111111111, 0)}
	ss := newTestSessions(t, store, c, time.Hour)
	if _, err := ss.SignIn(testPassword, "1.2.3.4", ""); err != ErrNotSetUp {
		t.Fatalf("sign-in before setup: %v", err)
	}
	setUp(t, store)
	if !ss.NeedsPassword() {
		t.Error("NeedsPassword() = false with a password")
	}

	if _, err := ss.SignIn("wrong-Password-1", "1.2.3.4", ""); err != ErrWrongSignIn {
		t.Errorf("wrong password: %v", err)
	}
	if _, err := ss.SignIn("", "1.2.3.4", ""); err != ErrWrongSignIn {
		t.Errorf("no password: %v", err)
	}
	first := signInNow(t, ss, testPassword, "1.2.3.4")
	if !signedIn(t, ss, first) || signedIn(t, ss, "") || signedIn(t, ss, "abc") {
		t.Fatal("Check doesn't tell the session from others")
	}

	// Another browser, while the first session is active: asked first, nothing ends yet.
	ctx, _, _ := ss.Check(first)
	c.add(30 * time.Second)
	res, err := ss.SignIn(testPassword, "5.6.7.8", "")
	if err != nil {
		t.Fatal(err)
	}
	if res.Cookie != "" || res.Ticket == "" || res.Other.IP != "1.2.3.4" || res.Other.Since.IsZero() {
		t.Fatalf("another browser signing in: %+v, want a ticket naming the first session", res)
	}
	if !signedIn(t, ss, first) {
		t.Fatal("the first session ended before the other browser said to open it there")
	}
	if _, err := ss.TakeOver("wrong", "5.6.7.8"); err != ErrTicketExpired {
		t.Errorf("a made-up ticket: %v", err)
	}
	// "Open it here": the old session ends, and its page learns where the new one came from.
	second, err := ss.TakeOver(res.Ticket, "5.6.7.8")
	if err != nil {
		t.Fatal(err)
	}
	if signedIn(t, ss, first) || !signedIn(t, ss, second) {
		t.Fatal("the old session still works, or the new one doesn't")
	}
	if ctx.Err() == nil {
		t.Error("the old session's context isn't cancelled: its connections stay open")
	}
	if _, _, ended := ss.Check(first); ended == nil || ended.Reason != api.SignedOutElsewhere || ended.IP != "5.6.7.8" {
		t.Errorf("old page told %+v", ended)
	}
	if _, err := ss.TakeOver(res.Ticket, "5.6.7.8"); err != ErrTicketExpired {
		t.Errorf("a ticket used twice: %v", err)
	}

	// A restart keeps the session.
	ss.Close()
	again := newTestSessions(t, store, c, time.Hour)
	if !signedIn(t, again, second) || signedIn(t, again, first) {
		t.Error("the session isn't kept across a restart")
	}
	file, _ := store.Session()
	if strings.Contains(file.Current.IDHash, second) {
		t.Error("session.toml has the session id itself")
	}
}

func TestTakeOver(t *testing.T) {
	store := storeIn(t)
	setUp(t, store)
	c := &clock{t: time.Unix(1_800_000_000, 0)}
	ss := newTestSessions(t, store, c, time.Hour)
	first := signInNow(t, ss, testPassword, "1.2.3.4")

	// The browser that has the session signs in again: no question.
	res, err := ss.SignIn(testPassword, "1.2.3.4", first)
	if err != nil || res.Cookie == "" {
		t.Fatalf("signing in again from the same browser: %+v %v", res, err)
	}
	first = res.Cookie

	// "Open it here?" answered too late.
	res, err = ss.SignIn(testPassword, "5.6.7.8", "")
	if err != nil || res.Ticket == "" {
		t.Fatalf("%+v %v", res, err)
	}
	c.add(TicketExpires + time.Second)
	if _, err := ss.TakeOver(res.Ticket, "5.6.7.8"); err != ErrTicketExpired {
		t.Errorf("a ticket after a minute: %v", err)
	}

	// The password changed between the question and the answer.
	res, err = ss.SignIn(testPassword, "5.6.7.8", "")
	if err != nil || res.Ticket == "" {
		t.Fatalf("%+v %v", res, err)
	}
	setUp(t, store) // a new hash of the same password counts as a change
	if _, err := ss.TakeOver(res.Ticket, "5.6.7.8"); err != ErrTicketExpired {
		t.Errorf("a ticket from before the password changed: %v", err)
	}
	if !signedIn(t, ss, first) {
		t.Error("a refused takeover ended the session")
	}
}

func TestNoPassword(t *testing.T) {
	store := storeIn(t)
	if err := store.UpdateLogin(func(l *settings.Login) error { l.NoPassword = true; return nil }); err != nil {
		t.Fatal(err)
	}
	c := &clock{t: time.Unix(1_800_000_000, 0)}
	ss := newTestSessions(t, store, c, time.Hour)
	if ss.NeedsPassword() {
		t.Error("NeedsPassword() = true without a password")
	}
	cookie := signInNow(t, ss, "", "1.2.3.4")
	// Unused for hours: still signed in (anyone could sign in again at once anyway).
	c.add(5 * time.Hour)
	if !signedIn(t, ss, cookie) {
		t.Error("signed out for going unused, without a password")
	}
	// Whatever is typed is fine; another browser is still asked first.
	res, err := ss.SignIn("an old password", "5.6.7.8", "")
	if err != nil || res.Ticket == "" {
		t.Errorf("another browser without a password: %+v %v", res, err)
	}
}

func TestSignOutReasons(t *testing.T) {
	store := storeIn(t)
	setUp(t, store)
	c := &clock{t: time.Unix(1_800_000_000, 0)}
	ss := newTestSessions(t, store, c, time.Hour)
	signIn := func() string {
		t.Helper()
		return signInNow(t, ss, testPassword, "1.2.3.4")
	}
	reason := func(cookie string) api.SignedOutReason {
		t.Helper()
		_, ok, ended := ss.Check(cookie)
		if ok || ended == nil {
			t.Fatalf("still signed in (or no reason): %v %+v", ok, ended)
		}
		return ended.Reason
	}

	// Unused for longer than the setting; activity keeps it.
	cookie := signIn()
	c.add(20 * time.Minute)
	ss.Active(cookie)
	c.add(20 * time.Minute)
	if !signedIn(t, ss, cookie) {
		t.Fatal("signed out although used 20 minutes ago")
	}
	c.add(11 * time.Minute)
	if got := reason(cookie); got != api.SignedOutIdle {
		t.Errorf("unused: %s", got)
	}

	// Log out.
	cookie = signIn()
	if !ss.LogOut(cookie) || reason(cookie) != api.SignedOutLogOut {
		t.Error("Log out")
	}

	// `milli signout` (or a new password): login.toml's mark ends sessions started before.
	cookie = signIn()
	c.add(time.Second)
	if err := store.UpdateLogin(func(l *settings.Login) error {
		l.SignOut = &settings.SignOutMark{At: c.now(), Reason: api.SignedOutCommand}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if got := reason(cookie); got != api.SignedOutCommand {
		t.Errorf("milli signout: %s", got)
	}
	c.add(time.Second)
	if cookie = signIn(); !signedIn(t, ss, cookie) {
		t.Error("a sign-in after `milli signout` doesn't work")
	}
}

// Signing out from the command line works whatever the clock did since the sign-in, and a
// mark from a clock that was ahead doesn't end later sign-ins. Nor after a restart.
func TestSignOutWithAClockThatMoved(t *testing.T) {
	store := storeIn(t)
	setUp(t, store)
	c := &clock{t: time.Unix(1_800_000_000, 0)}
	ss := newTestSessions(t, store, c, time.Hour)
	signOut := func() {
		t.Helper()
		if err := store.UpdateLogin(func(l *settings.Login) error {
			l.SignOut = &settings.SignOutMark{At: c.now(), Reason: api.SignedOutCommand}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	for i := range 2 { // the first mark ever, then another
		cookie := signInNow(t, ss, testPassword, "1.2.3.4")
		c.add(-10 * time.Minute)
		signOut()
		if signedIn(t, ss, cookie) {
			t.Errorf("%d: still signed in after a sign-out, with the clock set back", i)
		}
	}

	c.add(5 * time.Hour)
	signOut()
	c.add(-5 * time.Hour)
	cookie := signInNow(t, ss, testPassword, "1.2.3.4")
	if !signedIn(t, ss, cookie) {
		t.Error("signed out by a mark from before the sign-in, from a clock that was ahead")
	}
	if ss = newTestSessions(t, store, c, time.Hour); !signedIn(t, ss, cookie) {
		t.Error("the same, after a restart")
	}

	// A session an older Milli saved, without the mark: the times decide.
	ss.file.Current.SignOut = ""
	if signedIn(t, ss, cookie) {
		t.Error("an older Milli's session: the mark is later, and it's still signed in")
	}
}

// Waiting is simulated (synctest), here and in the next test: it takes no time, and a slow
// disk while signing in doesn't use up the wait.
func TestClosedPageSignsOut(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		store := storeIn(t)
		setUp(t, store)
		c := &clock{t: time.Unix(1_800_000_000, 0)}
		ss := newTestSessions(t, store, c, ClosedAfter)
		cookie := signInNow(t, ss, testPassword, "1.2.3.4")
		release := ss.Attach(cookie, "a")
		time.Sleep(3 * ClosedAfter)
		if !signedIn(t, ss, cookie) {
			t.Fatal("signed out while a page has the session open")
		}
		ss.PageClosed(cookie, "a")
		time.Sleep(3 * ClosedAfter)
		if !signedIn(t, ss, cookie) {
			t.Fatal("signed out while the closing page's stream is open")
		}
		release()
		time.Sleep(3 * ClosedAfter)
		if _, ok, ended := ss.Check(cookie); ok || ended == nil || ended.Reason != api.SignedOutClosed {
			t.Errorf("no page for a while: ok=%v ended=%+v", ok, ended)
		}
	})
}

// A page that lost its connection (it never said it was closed) finds its session again,
// with what was typed meanwhile; one that closes after all is forgotten soon.
func TestLostConnectionKeepsTheSession(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		store := storeIn(t)
		setUp(t, store)
		c := &clock{t: time.Unix(1_800_000_000, 0)}
		ss := newTestSessions(t, store, c, ClosedAfter)
		cookie := signInNow(t, ss, testPassword, "1.2.3.4")
		ss.Attach(cookie, "a")() // dropped
		time.Sleep(3 * ClosedAfter)
		if !signedIn(t, ss, cookie) {
			t.Fatal("signed out soon after the connection was lost")
		}
		release := ss.Attach(cookie, "a")
		ss.PageClosed(cookie, "other") // a page without the session open says nothing about this one
		release()
		time.Sleep(3 * ClosedAfter)
		if !signedIn(t, ss, cookie) {
			t.Fatal("signed out soon after the connection was lost again")
		}
		ss.PageClosed(cookie, "a") // its word comes after its stream ended
		time.Sleep(3 * ClosedAfter)
		if signedIn(t, ss, cookie) {
			t.Error("still signed in after the page was closed")
		}

		// It waits for the sign-out time with a password, and for droppedAfter without one.
		wait := func() time.Duration { ss.mu.Lock(); defer ss.mu.Unlock(); return ss.droppedWaitLocked() }
		if got := wait(); got != thirtyMinutes() {
			t.Errorf("with a password: waits %s", got)
		}
		if err := store.UpdateLogin(func(l *settings.Login) error { l.Password, l.NoPassword = nil, true; return nil }); err != nil {
			t.Fatal(err)
		}
		if got := wait(); got != time.Hour {
			t.Errorf("without one: waits %s", got)
		}
	})
}

// A password changed while a sign-in was being checked (the check is slow on purpose):
// that sign-in, checked against the old password, is refused rather than kept.
func TestSignInRacingAPasswordChange(t *testing.T) {
	// The check must be slow, as it is in Milli: the full cost.
	cheap := PasswordIterations
	PasswordIterations = productionIterations
	t.Cleanup(func() { PasswordIterations = cheap })
	store := storeIn(t)
	setUp(t, store)
	c := &clock{t: time.Unix(1_800_000_000, 0)}
	ss := newTestSessions(t, store, c, time.Hour)
	h, err := HashPassword("Another-Horse-9")
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		_, err := ss.SignIn(testPassword, "203.0.113.5", "")
		done <- err
	}()
	time.Sleep(20 * time.Millisecond) // the password check takes far longer than this
	if err := store.UpdateLogin(func(l *settings.Login) error {
		l.Password = h
		l.SignOut = &settings.SignOutMark{At: c.now(), Reason: api.SignedOutPassword}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != ErrWrongSignIn {
		t.Errorf("a sign-in checked against the old password: %v, want refused", err)
	}
}

// A copy of the session file written late (Active writes after letting go of the lock)
// never lands over a newer one.
func TestOlderSessionCopyIsntWrittenOverANewer(t *testing.T) {
	s := storeIn(t)
	setUp(t, s)
	c := &clock{t: time.Unix(1_000_000, 0)}
	ss := newTestSessions(t, s, c, time.Minute)
	signInNow(t, ss, testPassword, "198.51.100.1")

	ss.mu.Lock()
	older := ss.snapshotLocked()
	ss.file.Current.IP = "newer"
	newer := ss.snapshotLocked()
	ss.mu.Unlock()
	ss.writeSession(newer)
	ss.writeSession(older)
	f, err := s.Session()
	if err != nil || f.Current == nil || f.Current.IP != "newer" {
		t.Fatalf("session.toml: %+v %v", f.Current, err)
	}
}
