package cli

import (
	"fmt"
	"time"

	"github.com/spf13/cobra"

	"milli/internal/auth"
	"milli/internal/settings"
)

// The sign-in, changed from the command line only (the page can't change it): `milli
// password set`, `milli signout`, and `milli setup` (setup.go). None asks for the old password: running it on the machine, as this user, is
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
			"then just pressing Sign in). The old one isn't needed: running this on the machine,\n" +
			"as this user, is the proof. Whoever is signed in is signed out.",
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			store, p, err := a.loginTools(cmd)
			if err != nil {
				return err
			}
			cfg, err := store.Config()
			if err != nil {
				return err
			}
			hash, err := askPassword(p, cfg.PublicURL == "")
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
			if hash != nil {
				fmt.Fprintln(p.out, "✓ Password saved.")
			} else {
				fmt.Fprintln(p.out, "✓ Milli has no password now.")
			}
			fmt.Fprintln(p.out, "Anyone signed in to Milli was signed out.")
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

// setLoginPassword puts a new password in l, or none (nil).
func setLoginPassword(l *settings.Login, hash *settings.PasswordHash) {
	l.Password, l.NoPassword = hash, hash == nil
}

// askPassword asks for a new password (twice) until it's good, and returns its hash; nil
// when it's left empty on purpose (no password).
func askPassword(p *prompter, noneAllowed bool) (*settings.PasswordHash, error) {
	fmt.Fprintf(p.out, "At least %d characters, with an uppercase and a lowercase letter, a number and a symbol.\n",
		auth.MinPasswordLength)
	if noneAllowed {
		fmt.Fprintln(p.out, "Leave it empty for no password.")
	} else {
		fmt.Fprintln(p.out, "Milli has a domain (public-url), so it needs a password.")
	}
	for {
		pw, err := p.secret("New password: ")
		if err != nil {
			return nil, err
		}
		if pw == "" && !noneAllowed {
			fmt.Fprintln(p.out, "A domain needs a password. Try again.")
			continue
		}
		if pw == "" {
			none, err := p.yes("No password: anyone who can reach Milli can use it. Is that what you want?", false)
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
