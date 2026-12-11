package cli

import (
	"bufio"
	"bytes"
	"context"
	"strings"
	"testing"
	"time"

	"milli/internal/auth"
	"milli/internal/settings"
)

// answering is a prompter that reads the given answers, one per line, and records what was
// asked. Secret answers are read the same way (there's no terminal to hide them on).
func answering(answers ...string) (*prompter, *bytes.Buffer) {
	var out bytes.Buffer
	return &prompter{
		ctx: context.Background(),
		in:  bufio.NewReader(strings.NewReader(strings.Join(answers, "\n") + "\n")),
		out: &out,
	}, &out
}

func testStore(t *testing.T) *settings.Store {
	t.Helper()
	s, err := settings.NewStore(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

const goodPassword = "Correct-Horse-9"

func TestSetPassword(t *testing.T) {
	store := testStore(t)
	p, out := answering(
		"short",                         // too short and missing things
		goodPassword, "Correct-Horse-8", // doesn't match
		goodPassword, goodPassword,
	)
	before := time.Now().Add(-time.Second)
	if err := setPassword(p, store); err != nil {
		t.Fatal(err)
	}
	for _, said := range []string{"Not saved: the password needs at least 12 characters", "The two don't match"} {
		if !strings.Contains(out.String(), said) {
			t.Errorf("output lacks %q:\n%s", said, out)
		}
	}
	l, _ := store.Login()
	if !auth.VerifyPassword(l.Password, goodPassword) {
		t.Error("the password saved isn't the one typed")
	}
	if l.SignOut == nil || l.SignOut.Reason != settings.SignedOutPassword || l.SignOut.At.Before(before) {
		t.Errorf("a new password doesn't sign out: %+v", l.SignOut)
	}

	// Ctrl+C or the end of input saves nothing.
	p, _ = answering()
	if err := setPassword(p, testStore(t)); err != errCancelled {
		t.Errorf("no answer: %v", err)
	}
}

func TestConfirmTOTP(t *testing.T) {
	store := testStore(t)
	key, err := auth.NewTOTPKey()
	if err != nil {
		t.Fatal(err)
	}
	p, out := answering("12345678", auth.CodeAt(key, time.Now()))
	if err := confirmTOTP(p, store, key, "milli@test"); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), "That code doesn't match") || !strings.Contains(out.String(), auth.FormatTOTPKey(key)) {
		t.Errorf("output:\n%s", out)
	}
	l, _ := store.Login()
	if l.TOTP == nil || l.TOTP.Secret != key.Secret || l.SignOut == nil || l.SignOut.Reason != settings.SignedOutTOTP {
		t.Errorf("saved %+v / %+v", l.TOTP, l.SignOut)
	}

	// Enter alone cancels, and the key isn't saved: the old one keeps working.
	other, _ := auth.NewTOTPKey()
	p, _ = answering("")
	if err := confirmTOTP(p, store, other, "milli@test"); err != errCancelled {
		t.Errorf("Enter alone: %v", err)
	}
	if l, _ := store.Login(); l.TOTP.Secret != key.Secret {
		t.Error("a cancelled setup replaced the key")
	}
}

func TestSetUpPublic(t *testing.T) {
	// Nothing set up: a password, then TOTP skipped.
	store := testStore(t)
	p, out := answering(goodPassword, goodPassword, "n")
	if err := setUpPublic(p, store, "milli@test"); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), "Skipped. You can turn it on any time with `milli totp setup`") {
		t.Errorf("output:\n%s", out)
	}
	l, _ := store.Login()
	if l.Password == nil || l.TOTP != nil {
		t.Errorf("after setup: %+v", l)
	}

	// Already set up: Enter keeps the password and the TOTP.
	key, _ := auth.NewTOTPKey()
	_ = store.UpdateLogin(func(l *settings.Login) error { l.TOTP = key; return nil })
	p, out = answering("", "")
	if err := setUpPublic(p, store, "milli@test"); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), "A password is already set. Keep it?") || !strings.Contains(out.String(), "TOTP is on. Keep it?") {
		t.Errorf("output:\n%s", out)
	}
	if l2, _ := store.Login(); l2.Password.Hash != l.Password.Hash || l2.TOTP.Secret != key.Secret {
		t.Error("kept settings changed")
	}
}

func TestModeSetting(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", dir)
	// Back to private needs no questions; public needs a terminal (none here).
	if _, err := runCLI(t, "config", "set", "mode", "private"); err != nil {
		t.Fatal(err)
	}
	if _, err := runCLI(t, "config", "set", "mode", "public"); err == nil || !strings.Contains(err.Error(), "run it in a terminal") {
		t.Errorf("public without a terminal: %v", err)
	}
	if _, err := runCLI(t, "config", "set", "mode", "open"); err == nil {
		t.Error("mode open accepted")
	}
	if _, ok := readConfigFile(t, dir)["mode"]; ok {
		t.Error("private is written to config.toml (it's the default)")
	}
	// The service can't answer questions: it doesn't start in public mode before setup.
	store, _ := settings.NewStore(dir+"/milli", nil)
	if err := (&app{}).readyForPublic(context.Background(), store); err != errPublicNotSetUp {
		t.Errorf("public mode without a password and no terminal: %v", err)
	}
	out, err := runCLI(t, "signout")
	if err != nil || !strings.Contains(out, "private mode") {
		t.Errorf("signout in private mode: %v %s", err, out)
	}
}
