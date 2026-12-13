package cli

import (
	"bufio"
	"bytes"
	"context"
	"strings"
	"testing"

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

func TestAskPassword(t *testing.T) {
	p, out := answering(
		"short",                         // too short and missing things
		goodPassword, "Correct-Horse-8", // doesn't match
		"", "n", // empty, but not meant
		goodPassword, goodPassword,
	)
	h, err := askPassword(p)
	if err != nil {
		t.Fatal(err)
	}
	for _, said := range []string{"Not saved: the password needs at least 8 characters", "The two don't match", "No password:"} {
		if !strings.Contains(out.String(), said) {
			t.Errorf("output lacks %q:\n%s", said, out)
		}
	}
	if h == nil || !auth.VerifyPassword(h, goodPassword) {
		t.Error("the password returned isn't the one typed")
	}

	// Empty on purpose: no password.
	p, _ = answering("", "y")
	if h, err := askPassword(p); err != nil || h != nil {
		t.Errorf("no password: %v %v", h, err)
	}

	// Ctrl+C or the end of input: nothing.
	p, _ = answering()
	if _, err := askPassword(p); err != errCancelled {
		t.Errorf("no answer: %v", err)
	}
}

func TestSetLoginPassword(t *testing.T) {
	h, _ := auth.HashPassword(goodPassword)
	l := settings.Login{NoPassword: true}
	setLoginPassword(&l, h)
	if l.Password != h || l.NoPassword || !l.SetUp() {
		t.Errorf("a password: %+v", l)
	}
	setLoginPassword(&l, nil)
	if l.Password != nil || !l.NoPassword || !l.SetUp() {
		t.Errorf("no password: %+v", l)
	}
}

func TestSetup(t *testing.T) {
	store := testStore(t)

	// The first time: every network, port 8080, a domain, no password, terminal off.
	p, out := answering("2", "8080", "milli.example.com", "", "y", "", "")
	if err := runSetup(p, store); err != nil {
		t.Fatal(err)
	}
	cfg, _ := store.Config()
	l, _ := store.Login()
	st, _ := store.Settings()
	if cfg.Host != "0.0.0.0" || cfg.Port != 8080 || cfg.PublicURL != "https://milli.example.com" {
		t.Errorf("config: %+v", cfg)
	}
	if !l.SetUp() || l.Password != nil || !l.NoPassword || st.Terminal.AllowRemote {
		t.Errorf("login %+v, allow remote %v", l, st.Terminal.AllowRemote)
	}
	for _, said := range []string{"Warning: no password while Milli listens on every network", "Start Milli with `milli`"} {
		if !strings.Contains(out.String(), said) {
			t.Errorf("output lacks %q:\n%s", said, out)
		}
	}

	// Again, keeping everything but the terminal: nobody is signed out.
	p, out = answering("", "", "", "", "y", "")
	if err := runSetup(p, store); err != nil {
		t.Fatal(err)
	}
	cfg2, _ := store.Config()
	l2, _ := store.Login()
	st, _ = store.Settings()
	if cfg2 != cfg || !l2.NoPassword || !l2.SignOut.At.Equal(l.SignOut.At) || !st.Terminal.AllowRemote {
		t.Errorf("kept: config %+v, login %+v, allow remote %v\n%s", cfg2, l2, st.Terminal.AllowRemote, out)
	}
	if !strings.Contains(out.String(), "Milli has no password. Keep it that way?") {
		t.Errorf("output:\n%s", out)
	}

	// Back to this machine only, no domain, a password.
	p, out = answering("1", "", "none", "n", goodPassword, goodPassword, "", "")
	if err := runSetup(p, store); err != nil {
		t.Fatal(err)
	}
	cfg, _ = store.Config()
	l, _ = store.Login()
	if cfg.Host != "" || cfg.PublicURL != "" || cfg.Port != 8080 {
		t.Errorf("config: %+v", cfg)
	}
	if l.Password == nil || l.NoPassword || l.SignOut == nil || l.SignOut.Reason != settings.SignedOutPassword {
		t.Errorf("login: %+v", l)
	}
	if strings.Contains(out.String(), "Warning") || !strings.Contains(out.String(), "Anyone signed in to Milli was signed out") {
		t.Errorf("output:\n%s", out)
	}

	// Answered, then not saved: nothing changes.
	p, _ = answering("2", "9999", "", "", "", "n")
	if err := runSetup(p, store); err != errCancelled {
		t.Fatalf("not saved: %v", err)
	}
	if cfg2, _ := store.Config(); cfg2 != cfg {
		t.Errorf("not saved, but changed: %+v", cfg2)
	}
}

func TestSetupDefaults(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", dir)
	if _, err := runCLI(t, "serve"); err != errNotSetUp {
		t.Fatalf("serve before setup: %v", err)
	}
	store, _ := settings.NewStore(dir+"/milli", nil)
	_ = store.UpdateConfig(func(c *settings.Config) error {
		c.Port, c.Host, c.PublicURL = 8080, "0.0.0.0", "https://milli.example.com"
		return nil
	})
	out, err := runCLI(t, "setup", "--defaults")
	if err != nil {
		t.Fatal(err)
	}
	l, _ := store.Login()
	if !l.SetUp() || !l.NoPassword || !strings.Contains(out, "every network") || !strings.Contains(out, "Warning: no password") {
		t.Errorf("login %+v\n%s", l, out)
	}
	// Where Milli listens, as config.toml said before, is kept.
	if cfg, _ := store.Config(); cfg.Port != 8080 || cfg.Host != "0.0.0.0" || cfg.PublicURL != "https://milli.example.com" {
		t.Errorf("--defaults changed config.toml: %+v", cfg)
	}
	// Already set up: nothing changes (a script may run it every time).
	h, _ := auth.HashPassword(goodPassword)
	_ = store.UpdateLogin(func(l *settings.Login) error { setLoginPassword(l, h); return nil })
	out, err = runCLI(t, "setup", "--defaults")
	if err != nil || !strings.Contains(out, "already set up") {
		t.Errorf("again: %v %s", err, out)
	}
	if l, _ := store.Login(); l.Password == nil {
		t.Error("--defaults removed the password")
	}
	// Without a terminal, the questions can't be asked.
	if _, err := runCLI(t, "setup"); err == nil || !strings.Contains(err.Error(), "--defaults") {
		t.Errorf("setup without a terminal: %v", err)
	}
}

func TestNoModeAnyMore(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	if _, err := runCLI(t, "config", "set", "mode", "public"); err == nil || !strings.Contains(err.Error(), "unknown setting") {
		t.Errorf("config set mode: %v", err)
	}
	out, err := runCLI(t, "signout")
	if err != nil || !strings.Contains(out, "Signed out") {
		t.Errorf("signout: %v %s", err, out)
	}
	if _, err := runCLI(t, "totp", "on"); err == nil || !strings.Contains(err.Error(), "unknown command") {
		t.Errorf("totp is gone: %v", err)
	}
}
