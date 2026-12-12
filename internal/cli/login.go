package cli

import (
	"fmt"
	"os"
	"time"

	"github.com/spf13/cobra"

	"milli/internal/auth"
	"milli/internal/settings"
)

// The sign-in, changed from the command line only (the page can't change it): `milli
// password set`, `milli totp on`, `milli totp off`, `milli signout`, and `milli setup`
// (setup.go). None asks for the old password: running it on the machine, as this user, is
// the proof. Each change signs out whoever is signed in (login.toml's sign-out mark, which
// a running Milli sees at once).

func (a *app) passwordCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "password",
		Short: "Set the password Milli asks for",
	}
	cmd.AddCommand(&cobra.Command{
		Use:   "set",
		Short: "Set or change the password, or remove it (signs out whoever is signed in)",
		Long: "Set or change the password Milli asks for; leave it empty for none (signing in is\n" +
			"then just pressing Sign in, and TOTP is turned off). The old one isn't needed:\n" +
			"running this on the machine, as this user, is the proof. Whoever is signed in is\n" +
			"signed out.",
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			store, p, err := a.loginTools(cmd)
			if err != nil {
				return err
			}
			l, err := store.Login()
			if err != nil {
				return err
			}
			hash, err := askPassword(p, l.TOTP != nil)
			if err != nil {
				return err
			}
			if err := store.UpdateLogin(func(l *settings.Login) error {
				setLoginPassword(l, hash)
				l.SignOut = signOutMark(settings.SignedOutPassword)
				return nil
			}); err != nil {
				return err
			}
			switch {
			case hash != nil:
				fmt.Fprintln(p.out, "✓ Password saved.")
			case l.TOTP != nil:
				fmt.Fprintln(p.out, "✓ Milli has no password now, and TOTP is off.")
			default:
				fmt.Fprintln(p.out, "✓ Milli has no password now.")
			}
			fmt.Fprintln(p.out, "Anyone signed in to Milli was signed out.")
			return nil
		},
	})
	return cmd
}

func (a *app) totpCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "totp",
		Short: "Two-factor sign-in: a code from an authenticator app, with the password",
	}
	cmd.AddCommand(&cobra.Command{
		Use:   "on",
		Short: "Turn TOTP on, or set it up again (e.g. on a new phone)",
		Long: "Set up two-factor sign-in: Milli then also asks for the 6-digit code from an\n" +
			"authenticator app (Aegis, 2FAS, Google Authenticator, Bitwarden…). It needs a\n" +
			"password. Run it again to move to a new phone: the old codes keep working until the\n" +
			"new one is confirmed. Whoever is signed in is signed out.",
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			store, p, err := a.loginTools(cmd)
			if err != nil {
				return err
			}
			l, err := store.Login()
			if err != nil {
				return err
			}
			if l.Password == nil {
				return errTOTPNeedsPassword
			}
			if l.TOTP != nil {
				replace, err := p.yes("TOTP is already on. Replace it with a new key?", false)
				if err != nil {
					return err
				}
				if !replace {
					fmt.Fprintln(p.out, "Kept as it is.")
					return nil
				}
			}
			key, err := askTOTP(p, accountName())
			if err != nil {
				return err
			}
			if err := store.UpdateLogin(func(l *settings.Login) error {
				if l.Password == nil { // removed meanwhile
					return errTOTPNeedsPassword
				}
				l.TOTP = key
				l.SignOut = signOutMark(settings.SignedOutTOTP)
				return nil
			}); err != nil {
				return err
			}
			if l.TOTP != nil {
				fmt.Fprintln(p.out, "✓ TOTP replaced. The old code in your app no longer works: you can delete it there.")
			} else {
				fmt.Fprintln(p.out, "✓ TOTP is on.")
			}
			fmt.Fprintln(p.out, "Anyone signed in to Milli was signed out.")
			return nil
		},
	})
	cmd.AddCommand(&cobra.Command{
		Use:   "off",
		Short: "Turn TOTP off: signing in asks only for the password",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			store, p, err := a.loginTools(cmd)
			if err != nil {
				return err
			}
			l, err := store.Login()
			if err != nil {
				return err
			}
			if l.TOTP == nil {
				fmt.Fprintln(p.out, "TOTP is already off.")
				return nil
			}
			off, err := p.yes("Turn off two-factor sign-in? Signing in will need only the password.", false)
			if err != nil || !off {
				if err == nil {
					fmt.Fprintln(p.out, "Kept as it is.")
				}
				return err
			}
			if err := store.UpdateLogin(func(l *settings.Login) error {
				l.TOTP = nil
				l.SignOut = signOutMark(settings.SignedOutTOTP)
				return nil
			}); err != nil {
				return err
			}
			fmt.Fprintln(p.out, "✓ TOTP is off. Anyone signed in to Milli was signed out.")
			return nil
		},
	})
	return cmd
}

func (a *app) signoutCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "signout",
		Short: "Sign out whoever is signed in to Milli",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			store, err := a.store()
			if err != nil {
				return err
			}
			if err := store.UpdateLogin(func(l *settings.Login) error {
				l.SignOut = signOutMark(settings.SignedOutCommand)
				return nil
			}); err != nil {
				return err
			}
			fmt.Fprintln(cmd.OutOrStdout(), "✓ Signed out: opening Milli asks to sign in again.")
			return nil
		},
	}
}

// errTOTPNeedsPassword: TOTP is a second step after the password, never instead of it.
var errTOTPNeedsPassword = fmt.Errorf("TOTP needs a password: set one first with `milli password set`")

// loginTools opens the settings and the terminal the questions are asked on.
func (a *app) loginTools(cmd *cobra.Command) (*settings.Store, *prompter, error) {
	store, err := a.store()
	if err != nil {
		return nil, nil, err
	}
	p, err := terminalPrompter(cmd.Context(), cmd.OutOrStdout())
	return store, p, err
}

// signOutMark signs out every session started before now.
func signOutMark(reason string) *settings.SignOutMark {
	return &settings.SignOutMark{At: time.Now().UTC(), Reason: reason}
}

// accountName names this Milli in the authenticator app's list: milli@<this machine>.
func accountName() string {
	if h, err := os.Hostname(); err == nil && h != "" {
		return "milli@" + h
	}
	return "milli"
}

// setLoginPassword puts a new password in l, or none (nil), which turns TOTP off too.
func setLoginPassword(l *settings.Login, hash *settings.PasswordHash) {
	l.Password, l.NoPassword = hash, hash == nil
	if hash == nil {
		l.TOTP = nil
	}
}

// askPassword asks for a new password (twice) until it's good, and returns its hash; nil
// when it's left empty on purpose (no password). totpOn: say that no password turns TOTP
// off.
func askPassword(p *prompter, totpOn bool) (*settings.PasswordHash, error) {
	fmt.Fprintf(p.out, "At least %d characters, with an uppercase and a lowercase letter, a number and a symbol.\n",
		auth.MinPasswordLength)
	fmt.Fprintln(p.out, "Leave it empty for no password.")
	for {
		pw, err := p.secret("New password: ")
		if err != nil {
			return nil, err
		}
		if pw == "" {
			question := "No password: anyone who can reach Milli can use it. Is that what you want?"
			if totpOn {
				question = "No password: anyone who can reach Milli can use it, and TOTP is turned off. Is that what you want?"
			}
			none, err := p.yes(question, false)
			if err != nil {
				return nil, err
			}
			if none {
				return nil, nil
			}
			continue
		}
		if err := auth.CheckPassword(pw); err != nil {
			fmt.Fprintf(p.out, "Not saved: %s. Try again.\n", err)
			continue
		}
		again, err := p.secret("Again: ")
		if err != nil {
			return nil, err
		}
		if again != pw {
			fmt.Fprintln(p.out, "The two don't match. Try again.")
			continue
		}
		return auth.HashPassword(pw)
	}
}

// askTOTP makes a new TOTP key, shows it (QR code and text), and returns it once a code
// from the app matches. Nothing is saved: until the caller saves it, the old key, if any,
// keeps working.
func askTOTP(p *prompter, account string) (*settings.TOTPKey, error) {
	key, err := auth.NewTOTPKey()
	if err != nil {
		return nil, err
	}
	return key, confirmTOTP(p, key, account)
}

// confirmTOTP shows a key (QR code and text) and returns once a code from the app matches
// (errCancelled for Enter alone).
func confirmTOTP(p *prompter, key *settings.TOTPKey, account string) error {
	qr, err := auth.QRCode(auth.TOTPURI(key, account))
	if err != nil {
		return err
	}
	fmt.Fprintln(p.out)
	fmt.Fprintln(p.out, "Scan this with your authenticator app:")
	fmt.Fprintln(p.out)
	fmt.Fprint(p.out, qr)
	fmt.Fprintln(p.out)
	fmt.Fprintf(p.out, "Or type this key into the app: %s\n", auth.FormatTOTPKey(key))
	fmt.Fprintf(p.out, "(account: %s, time-based, 6 digits)\n", account)
	fmt.Fprintln(p.out)
	for {
		code, err := p.ask("Enter the code from the app (Enter alone cancels): ")
		if err != nil {
			return err
		}
		if code == "" {
			return errCancelled
		}
		if _, ok := auth.VerifyTOTP(key, code, time.Now(), 0); ok {
			return nil
		}
		fmt.Fprintf(p.out, "That code doesn't match. Check that the app shows the code for %s,\n", account)
		fmt.Fprintln(p.out, "and that this machine's clock and the phone's are right. Try again.")
	}
}
