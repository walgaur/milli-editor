package auth

import (
	"encoding/base32"
	"io"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"

	"milli/internal/settings"
)

func TestCheckPassword(t *testing.T) {
	for _, tc := range []struct {
		pw      string
		missing string // part of the message; "" = accepted
	}{
		{"Correct-Horse-9", ""},
		{"Ünïcødé pässwörd 1!X", ""},
		{"Short-1a", "at least 12 characters"},
		{"no-uppercase-123", "an uppercase letter"},
		{"NO-LOWERCASE-123", "a lowercase letter"},
		{"No-Numbers-Here", "a number"},
		{"NoSymbolsHere123", "a symbol"},
		{"has spaces only 1A", "a symbol"}, // a space isn't a symbol
		{"", "at least 12 characters, an uppercase letter, a lowercase letter, a number and a symbol"},
		{"Tab\tInside-1234", "control characters"},
	} {
		err := CheckPassword(tc.pw)
		switch {
		case tc.missing == "" && err != nil:
			t.Errorf("CheckPassword(%q) = %v, want accepted", tc.pw, err)
		case tc.missing != "" && (err == nil || !strings.Contains(err.Error(), tc.missing)):
			t.Errorf("CheckPassword(%q) = %v, want one saying %q", tc.pw, err, tc.missing)
		}
	}
}

func TestPasswordHash(t *testing.T) {
	h, err := HashPassword("Correct-Horse-9")
	if err != nil {
		t.Fatal(err)
	}
	if h.Algorithm != "pbkdf2-sha256" || h.Iterations != passwordIterations || strings.Contains(h.Hash, "Horse") {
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

// RFC 6238, appendix B (SHA-1): the secret "12345678901234567890" and 8-digit codes.
func TestTOTPCodes(t *testing.T) {
	secret := []byte("12345678901234567890")
	for _, tc := range []struct {
		unix int64
		code string
	}{
		{59, "94287082"},
		{1111111109, "07081804"},
		{1111111111, "14050471"},
		{1234567890, "89005924"},
		{2000000000, "69279037"},
		{20000000000, "65353130"},
	} {
		if got := totpCode(secret, tc.unix/30, 8); got != tc.code {
			t.Errorf("code at %d = %s, want %s", tc.unix, got, tc.code)
		}
		if got := totpCode(secret, tc.unix/30, 6); got != tc.code[2:] {
			t.Errorf("6-digit code at %d = %s, want %s", tc.unix, got, tc.code[2:])
		}
	}
}

func TestVerifyTOTP(t *testing.T) {
	key := &settings.TOTPKey{Secret: base32NoPad.EncodeToString([]byte("12345678901234567890"))}
	at := time.Unix(1111111111, 0) // code 050471, step 37037037
	step, ok := VerifyTOTP(key, "050 471", at, 0)
	if !ok || step != 37037037 {
		t.Fatalf("VerifyTOTP = %d, %v", step, ok)
	}
	if _, ok := VerifyTOTP(key, "050471", at, step); ok {
		t.Error("a code is accepted twice")
	}
	// The codes 30 seconds before and after are accepted (a phone clock a little off),
	// not those further away.
	for _, d := range []time.Duration{-30 * time.Second, 30 * time.Second} {
		if _, ok := VerifyTOTP(key, "050471", at.Add(d), 0); !ok {
			t.Errorf("code refused %v away", d)
		}
	}
	if _, ok := VerifyTOTP(key, "050471", at.Add(90*time.Second), 0); ok {
		t.Error("a code from 90 seconds ago is accepted")
	}
	for _, wrong := range []string{"050472", "14050471", "", "05047x"} {
		if _, ok := VerifyTOTP(key, wrong, at, 0); ok {
			t.Errorf("%q is accepted", wrong)
		}
	}
}

func TestNewTOTPKey(t *testing.T) {
	k, err := NewTOTPKey()
	if err != nil {
		t.Fatal(err)
	}
	secret, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(k.Secret)
	if err != nil || len(secret) != totpSecretBytes {
		t.Fatalf("key = %+v (%v)", k, err)
	}
	uri := TOTPURI(k, "milli@box")
	for _, part := range []string{"otpauth://totp/Milli:milli@box?", "secret=" + k.Secret, "digits=6", "issuer=Milli", "period=30"} {
		if !strings.Contains(uri, part) {
			t.Errorf("URI %s lacks %s", uri, part)
		}
	}
	if got := FormatTOTPKey(&settings.TOTPKey{Secret: "ABCDEFGHIJ"}); got != "ABCD EFGH IJ" {
		t.Errorf("FormatTOTPKey = %q", got)
	}
	if q, err := QRCode(uri); err != nil || !strings.Contains(q, "▀") {
		t.Errorf("QRCode: %v", err)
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
	s, err := settings.NewStore(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

const testPassword = "Correct-Horse-9"

// setUp gives the store a password, and a TOTP key when withTOTP.
func setUp(t *testing.T, s *settings.Store, withTOTP bool) *settings.TOTPKey {
	t.Helper()
	h, err := HashPassword(testPassword)
	if err != nil {
		t.Fatal(err)
	}
	var key *settings.TOTPKey
	if withTOTP {
		key = &settings.TOTPKey{Secret: base32NoPad.EncodeToString([]byte("12345678901234567890"))}
	}
	if err := s.UpdateLogin(func(l *settings.Login) error { l.Password, l.TOTP = h, key; return nil }); err != nil {
		t.Fatal(err)
	}
	return key
}

func newTestSessions(t *testing.T, s *settings.Store, c *clock, closedAfter time.Duration) *Sessions {
	t.Helper()
	ss, err := newSessions(s, thirtyMinutes, discard(), c.now, closedAfter, closedAfter)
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

func TestSignIn(t *testing.T) {
	store := storeIn(t)
	c := &clock{t: time.Unix(1111111111, 0)}
	ss := newTestSessions(t, store, c, time.Hour)
	if _, err := ss.SignIn(testPassword, "", "1.2.3.4"); err != ErrNotSetUp {
		t.Fatalf("sign-in before setup: %v", err)
	}
	setUp(t, store, true) // code at this time: 050471

	if _, err := ss.SignIn("wrong-Password-1", "050471", "1.2.3.4"); err != ErrWrongSignIn {
		t.Errorf("wrong password: %v", err)
	}
	if _, err := ss.SignIn(testPassword, "123456", "1.2.3.4"); err != ErrWrongSignIn {
		t.Errorf("wrong code: %v", err)
	}
	if _, err := ss.SignIn(testPassword, "", "1.2.3.4"); err != ErrWrongSignIn {
		t.Errorf("no code: %v", err)
	}
	first, err := ss.SignIn(testPassword, "050471", "1.2.3.4")
	if err != nil {
		t.Fatal(err)
	}
	if !signedIn(t, ss, first) || signedIn(t, ss, "") || signedIn(t, ss, "abc") {
		t.Fatal("Check doesn't tell the session from others")
	}
	// The same code can't be used again, even by the right person.
	if _, err := ss.SignIn(testPassword, "050471", "5.6.7.8"); err != ErrWrongSignIn {
		t.Errorf("a code used twice: %v", err)
	}

	// The newest sign-in wins; the old page learns where it came from.
	ctx, _, _ := ss.Check(first)
	c.add(30 * time.Second)
	second, err := ss.SignIn(testPassword, totpCode([]byte("12345678901234567890"), c.now().Unix()/30, 6), "5.6.7.8")
	if err != nil {
		t.Fatal(err)
	}
	if signedIn(t, ss, first) || !signedIn(t, ss, second) {
		t.Fatal("the old session still works, or the new one doesn't")
	}
	if ctx.Err() == nil {
		t.Error("the old session's context isn't cancelled: its connections stay open")
	}
	if _, _, ended := ss.Check(first); ended == nil || ended.Reason != settings.SignedOutElsewhere || ended.IP != "5.6.7.8" {
		t.Errorf("old page told %+v", ended)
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

func TestSignOutReasons(t *testing.T) {
	store := storeIn(t)
	setUp(t, store, false)
	c := &clock{t: time.Unix(1_800_000_000, 0)}
	ss := newTestSessions(t, store, c, time.Hour)
	signIn := func() string {
		t.Helper()
		cookie, err := ss.SignIn(testPassword, "", "1.2.3.4")
		if err != nil {
			t.Fatal(err)
		}
		return cookie
	}
	reason := func(cookie string) string {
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
	if got := reason(cookie); got != settings.SignedOutIdle {
		t.Errorf("unused: %s", got)
	}

	// Log out.
	cookie = signIn()
	if !ss.LogOut(cookie) || reason(cookie) != settings.SignedOutLogOut {
		t.Error("Log out")
	}

	// `milli signout` (or a new password): login.toml's mark ends sessions started before.
	cookie = signIn()
	c.add(time.Second)
	if err := store.UpdateLogin(func(l *settings.Login) error {
		l.SignOut = &settings.SignOutMark{At: c.now(), Reason: settings.SignedOutCommand}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if got := reason(cookie); got != settings.SignedOutCommand {
		t.Errorf("milli signout: %s", got)
	}
	c.add(time.Second)
	if cookie = signIn(); !signedIn(t, ss, cookie) {
		t.Error("a sign-in after `milli signout` doesn't work")
	}
}

func TestClosedPageSignsOut(t *testing.T) {
	store := storeIn(t)
	setUp(t, store, false)
	c := &clock{t: time.Unix(1_800_000_000, 0)}
	ss := newTestSessions(t, store, c, 50*time.Millisecond)
	cookie, err := ss.SignIn(testPassword, "", "1.2.3.4")
	if err != nil {
		t.Fatal(err)
	}
	release := ss.Attach(cookie)
	time.Sleep(150 * time.Millisecond)
	if !signedIn(t, ss, cookie) {
		t.Fatal("signed out while a page has the session open")
	}
	release()
	time.Sleep(150 * time.Millisecond)
	if _, ok, ended := ss.Check(cookie); ok || ended == nil || ended.Reason != settings.SignedOutClosed {
		t.Errorf("no page for a while: ok=%v ended=%+v", ok, ended)
	}
}

// A password changed while a sign-in was being checked (the check is slow on purpose):
// that sign-in, checked against the old password, is refused rather than kept.
func TestSignInRacingAPasswordChange(t *testing.T) {
	store := storeIn(t)
	setUp(t, store, false)
	c := &clock{t: time.Unix(1_800_000_000, 0)}
	ss := newTestSessions(t, store, c, time.Hour)
	h, err := HashPassword("Another-Horse-9")
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		_, err := ss.SignIn(testPassword, "", "203.0.113.5")
		done <- err
	}()
	time.Sleep(20 * time.Millisecond) // the password check takes far longer than this
	if err := store.UpdateLogin(func(l *settings.Login) error {
		l.Password = h
		l.SignOut = &settings.SignOutMark{At: c.now(), Reason: settings.SignedOutPassword}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != ErrWrongSignIn {
		t.Errorf("a sign-in checked against the old password: %v, want refused", err)
	}
}
