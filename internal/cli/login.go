package cli

import (
	"fmt"
	"os"
	"time"

	"github.com/spf13/cobra"

	"milli/internal/auth"
	"milli/internal/instance"
	"milli/internal/settings"
)

// Public mode's sign-in, set up from the command line only (the page can't change it):
// `milli password set`, `milli totp setup`, `milli totp off`, `milli signout`, and the
// guided setup of `milli config set mode public`. Each change signs out whoever is signed
// in (login.toml's sign-out mark, which a running Milli sees at once).

func (a *app) passwordCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "password",
		Short: "Set the password public mode asks for",
	}
	cmd.AddCommand(&cobra.Command{
		Use:   "set",
		Short: "Set or change the password (signs out whoever is signed in)",
		Long: "Set or change the password public mode asks for. The old one isn't needed:\n" +
			"running this on the machine, as this user, is the proof. Whoever is signed in is\n" +
			"signed out.",
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			store, p, err := a.loginTools(cmd)
			if err != nil {
				return err
			}
			if err := setPassword(p, store); err != nil {
				return err
			}
			fmt.Fprintln(p.out, "✓ Password saved. Anyone signed in to Milli was signed out.")
			return nil
		},
	})
	return cmd
}

func (a *app) totpCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "totp",
		Short: "Two-factor sign-in: a code from an authenticator app (public mode)",
	}
	cmd.AddCommand(&cobra.Command{
		Use:   "setup",
		Short: "Turn TOTP on, or set it up again (e.g. on a new phone)",
		Long: "Set up two-factor sign-in: public mode then also asks for the 6-digit code from an\n" +
			"authenticator app (Aegis, 2FAS, Google Authenticator, Bitwarden…). Run it again to move\n" +
			"to a new phone: the old codes keep working until the new one is confirmed. Whoever is\n" +
			"signed in is signed out.",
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
			if l.TOTP != nil {
				replace, err := p.yes("TOTP is already set up. Replace it?", false)
				if err != nil {
					return err
				}
				if !replace {
					fmt.Fprintln(p.out, "Kept as it is.")
					return nil
				}
			}
			if err := setUpTOTP(p, store, accountName()); err != nil {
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
		Short: "Sign out whoever is signed in (public mode)",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			store, err := a.store()
			if err != nil {
				return err
			}
			cfg, err := store.Config()
			if err != nil {
				return err
			}
			// Written whatever the mode: the running Milli may be in public mode while
			// config.toml says private (started with --mode public, or switched since).
			if err := store.UpdateLogin(func(l *settings.Login) error {
				l.SignOut = signOutMark(settings.SignedOutCommand)
				return nil
			}); err != nil {
				return err
			}
			out := cmd.OutOrStdout()
			if !cfg.Public() && !instance.Where(store.Dir(), cfg).PublicMode {
				fmt.Fprintln(out, "Milli is in private mode: there's no sign-in. To make old links stop working,")
				fmt.Fprintln(out, "run `milli token regenerate`.")
				return nil
			}
			fmt.Fprintln(out, "✓ Signed out. Signing in again needs the password (and the TOTP code).")
			return nil
		},
	}
}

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

// setPassword asks for a new password (twice) until it's good, and saves it.
func setPassword(p *prompter, store *settings.Store) error {
	fmt.Fprintf(p.out, "At least %d characters, with an uppercase and a lowercase letter, a number and a symbol.\n",
		auth.MinPasswordLength)
	for {
		pw, err := p.secret("New password: ")
		if err != nil {
			return err
		}
		if err := auth.CheckPassword(pw); err != nil {
			fmt.Fprintf(p.out, "Not saved: %s. Try again.\n", err)
			continue
		}
		again, err := p.secret("Again: ")
		if err != nil {
			return err
		}
		if again != pw {
			fmt.Fprintln(p.out, "The two don't match. Try again.")
			continue
		}
		h, err := auth.HashPassword(pw)
		if err != nil {
			return err
		}
		return store.UpdateLogin(func(l *settings.Login) error {
			l.Password = h
			l.SignOut = signOutMark(settings.SignedOutPassword)
			return nil
		})
	}
}

// setUpTOTP makes a new TOTP key, shows it (QR code and text), and saves it once a code
// from the app matches: until then the old key, if any, keeps working.
func setUpTOTP(p *prompter, store *settings.Store, account string) error {
	key, err := auth.NewTOTPKey()
	if err != nil {
		return err
	}
	return confirmTOTP(p, store, key, account)
}

// confirmTOTP shows a new key and saves it once the app's code matches.
func confirmTOTP(p *prompter, store *settings.Store, key *settings.TOTPKey, account string) error {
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
			break
		}
		fmt.Fprintf(p.out, "That code doesn't match. Check that the app shows the code for %s,\n", account)
		fmt.Fprintln(p.out, "and that this machine's clock and the phone's are right. Try again.")
	}
	return store.UpdateLogin(func(l *settings.Login) error {
		l.TOTP = key
		l.SignOut = signOutMark(settings.SignedOutTOTP)
		return nil
	})
}

// setUpPublic walks through public mode's sign-in: the password, then TOTP (recommended,
// not required). What's already set up can be kept.
func setUpPublic(p *prompter, store *settings.Store, account string) error {
	l, err := store.Login()
	if err != nil {
		return err
	}
	fmt.Fprintln(p.out, "Public mode: Milli asks for a password (and, if you like, a code from your phone)")
	fmt.Fprintln(p.out, "before anyone can use it. Use it when Milli is reachable from the internet.")
	fmt.Fprintln(p.out)
	fmt.Fprintln(p.out, "Step 1 of 2: password")
	keep := false
	if l.Password != nil {
		if keep, err = p.yes("A password is already set. Keep it?", true); err != nil {
			return err
		}
	}
	if !keep {
		if err := setPassword(p, store); err != nil {
			return err
		}
		fmt.Fprintln(p.out, "✓ Password saved.")
	}

	fmt.Fprintln(p.out)
	fmt.Fprintln(p.out, "Step 2 of 2: two-factor sign-in (recommended)")
	if l.TOTP != nil {
		if keep, err = p.yes("TOTP is on. Keep it?", true); err != nil || keep {
			return err
		}
	} else {
		fmt.Fprintln(p.out, "With TOTP, signing in also needs the 6-digit code from an app on your phone.")
		fmt.Fprintln(p.out, "Someone who learns your password still can't get in.")
		setUp, err := p.yes("Set it up now?", true)
		if err != nil {
			return err
		}
		if !setUp {
			fmt.Fprintln(p.out, "Skipped. You can turn it on any time with `milli totp setup`.")
			return nil
		}
	}
	if err := setUpTOTP(p, store, account); err != nil {
		return err
	}
	fmt.Fprintln(p.out, "✓ TOTP is on.")
	return nil
}
