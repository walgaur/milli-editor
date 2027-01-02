package cli

import (
	"cmp"
	"errors"
	"fmt"
	"io"
	"net"
	"strconv"
	"strings"

	"github.com/spf13/cobra"

	"milli/internal/address"
	"milli/internal/api"
	"milli/internal/instance"
	"milli/internal/settings"
)

// `milli setup`: the questions Milli needs answered before it starts the first time
// (serve refuses until then), asked again with the current answers as defaults whenever
// it runs later. Nothing is saved until the last question: Ctrl+C on the way changes
// nothing.

func (a *app) setupCmd() *cobra.Command {
	var defaults bool
	cmd := &cobra.Command{
		Use:   "setup",
		Short: "Set Milli up: where it listens, the password, the terminal",
		Long: "Set Milli up before it starts the first time: where it listens (this machine only,\n" +
			"or every network), the port, the domain of a reverse proxy in front, the password\n" +
			"(or none), and the terminal in browsers on other machines. Run it again to change\n" +
			"any of them: Enter keeps what's set. A running Milli restarts when where it listens\n" +
			"changes; a new password signs everyone out.",
		Example: "  milli setup\n" +
			"  milli setup --defaults   # no questions: this machine only, port 7070, no password",
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			if defaults {
				return a.setupDefaults(cmd.OutOrStdout())
			}
			store, p, err := a.loginTools(cmd)
			if errors.Is(err, errNoTerminal) {
				return errors.New("milli setup asks questions: run it in a terminal, or use `milli setup --defaults`")
			}
			if err != nil {
				return err
			}
			return runSetup(p, store)
		},
	}
	cmd.Flags().BoolVar(&defaults, "defaults", false,
		"set Milli up without questions: no password, and where it listens as config.toml says (by default this machine only, port 7070); nothing changes when it's already set up")
	return cmd
}

// setupAnswers are the answers to `milli setup`, saved together at the end.
type setupAnswers struct {
	host, publicURL string
	port            int
	// password is the new password's hash; nil with noPassword is none, nil without it
	// keeps the one there is.
	password    *settings.PasswordHash
	noPassword  bool
	allowRemote bool
}

// runSetup asks every question, shows the answers, and saves them once confirmed.
func runSetup(p *prompter, store *settings.Store) error {
	cfg, err := store.Config()
	if err != nil {
		return err
	}
	login, err := store.Login()
	if err != nil {
		return err
	}
	st, err := store.Settings()
	if err != nil {
		return err
	}
	first := !login.SetUp()
	ans := setupAnswers{host: cmp.Or(cfg.Host, address.DefaultHost), port: cfg.Port, publicURL: cfg.PublicURL, allowRemote: st.Terminal.AllowRemote}

	if first {
		fmt.Fprintln(p.out, "Milli setup: a few questions before Milli starts. Enter takes the answer in [brackets];")
	} else {
		fmt.Fprintln(p.out, "Milli setup: Enter keeps what's set now, shown in [brackets];")
	}
	fmt.Fprintln(p.out, "Ctrl+C stops without changing anything.")

	check := func(host string, port int) error {
		next := cfg
		next.Host, next.Port = host, port
		return canMove(store.Dir(), next)
	}
	if err := askWhere(p, &ans, check); err != nil {
		return err
	}
	if err := askSignIn(p, login, &ans); err != nil {
		return err
	}
	fmt.Fprintln(p.out)
	fmt.Fprintln(p.out, "5. The terminal in browsers on other machines")
	fmt.Fprintln(p.out, "   The terminal is a shell on this machine. In a browser on this machine it always works.")
	if ans.allowRemote, err = p.yes("   Allow it in browsers on other machines (or through a reverse proxy)?", ans.allowRemote); err != nil {
		return err
	}

	hasPassword := ans.password != nil || (login.Password != nil && !ans.noPassword)
	fmt.Fprintln(p.out)
	showSetup(p.out, ans, hasPassword)
	if save, err := p.yes("Save?", true); err != nil || !save {
		if err == nil {
			err = errCancelled
		}
		return err
	}
	change, err := saveSetup(store, ans, cfg, st)
	if err != nil {
		return err
	}
	fmt.Fprintln(p.out, "✓ Saved.")
	if !first && (ans.password != nil || ans.noPassword) {
		fmt.Fprintln(p.out, "Anyone signed in to Milli was signed out.")
	}
	afterSetup(p.out, store, change)
	return nil
}

// askWhere asks where Milli listens: this machine or every network, the port, the domain.
// check says why a running Milli couldn't listen on an address.
func askWhere(p *prompter, ans *setupAnswers, check func(host string, port int) error) error {
	fmt.Fprintln(p.out)
	fmt.Fprintln(p.out, "1. Where Milli listens")
	fmt.Fprintln(p.out, "   1) this machine only (127.0.0.1): use it here, or from elsewhere through a reverse proxy")
	fmt.Fprintln(p.out, "      or an SSH tunnel")
	fmt.Fprintln(p.out, "   2) every network (0.0.0.0): other machines reach it directly")
	choice := "1"
	if !address.IsLocal(ans.host) {
		choice = "2"
		if ans.host != "0.0.0.0" {
			fmt.Fprintf(p.out, "   (now: %s, which 2 replaces)\n", ans.host)
		}
	}
	for {
		answer, err := p.ask("   Choose [" + choice + "]: ")
		if err != nil {
			return err
		}
		switch cmp.Or(answer, choice) {
		case "1":
			ans.host = address.DefaultHost
		case "2":
			if address.IsLocal(ans.host) || answer != "" {
				ans.host = "0.0.0.0"
			}
		default:
			fmt.Fprintln(p.out, "   Type 1 or 2.")
			continue
		}
		break
	}

	fmt.Fprintln(p.out)
	for {
		answer, err := p.ask(fmt.Sprintf("2. Port [%d]: ", ans.port))
		if err != nil {
			return err
		}
		n := ans.port
		if answer != "" {
			if n, err = address.ParsePort(answer); err != nil {
				fmt.Fprintln(p.out, "   A number from 1 to 65535.")
				continue
			}
		}
		if err := check(ans.host, n); errors.Is(err, address.ErrNotLocalAddress) {
			return err // another port won't help
		} else if err != nil {
			fmt.Fprintf(p.out, "   Milli can't move there: %s\n", err)
			continue
		}
		ans.port = n
		break
	}

	fmt.Fprintln(p.out)
	fmt.Fprintln(p.out, "3. Your domain, if a reverse proxy (Caddy, nginx) is in front of Milli,")
	fmt.Fprintln(p.out, "   e.g. https://milli.example.com. Milli shows it as its address.")
	for {
		now := cmp.Or(ans.publicURL, "none")
		hint := ""
		if ans.publicURL != "" {
			hint = " (none removes it)"
		}
		answer, err := p.ask("   Domain" + hint + " [" + now + "]: ")
		if err != nil {
			return err
		}
		switch strings.ToLower(answer) {
		case "":
			return nil
		case "none", "-":
			ans.publicURL = ""
			return nil
		}
		if !strings.Contains(answer, "://") {
			answer = "https://" + answer
		}
		u, err := address.ParsePublicURL(answer)
		if err != nil {
			fmt.Fprintf(p.out, "   %s. Try again.\n", err)
			continue
		}
		ans.publicURL = u.String()
		return nil
	}
}

// askSignIn asks for the password (or none), keeping what's set when asked to.
func askSignIn(p *prompter, login settings.Login, ans *setupAnswers) error {
	fmt.Fprintln(p.out)
	fmt.Fprintln(p.out, "4. Password")
	// A domain (reverse proxy) needs a password: anyone who reaches the proxy reaches Milli.
	domain := ans.publicURL != ""
	if !domain {
		fmt.Fprintln(p.out, "   Without one, your sandboxed apps (Flatpak) can use Milli too, and so run anything as you.")
	}
	keep := false
	var err error
	switch {
	case login.Password != nil:
		keep, err = p.yes("   A password is set. Keep it?", true)
	case login.NoPassword && !domain:
		keep, err = p.yes("   Milli has no password. Keep it that way?", true)
	}
	if err != nil {
		return err
	}
	if !keep {
		hash, err := askPassword(p, !domain)
		if err != nil {
			return err
		}
		ans.password, ans.noPassword = hash, hash == nil
	}
	return nil
}

// showSetup lists the answers, with a warning for no password on every network.
func showSetup(w io.Writer, ans setupAnswers, hasPassword bool) {
	where := "this machine only"
	if !address.IsLocal(ans.host) {
		where = "every network"
	}
	yesNo := func(b bool, yes, no string) string {
		if b {
			return yes
		}
		return no
	}
	fmt.Fprintf(w, "  Listens on   %s (%s)\n", net.JoinHostPort(ans.host, strconv.Itoa(ans.port)), where)
	fmt.Fprintf(w, "  Domain       %s\n", cmp.Or(ans.publicURL, "none"))
	fmt.Fprintf(w, "  Password     %s\n", yesNo(hasPassword, "yes", "none (on this machine, only you can use Milli)"))
	fmt.Fprintf(w, "  Terminal     %s\n", yesNo(ans.allowRemote, "in every browser", "only in a browser on this machine"))
	if !hasPassword && !address.IsLocal(ans.host) {
		fmt.Fprintln(w)
		fmt.Fprintf(w, "Warning: no password while Milli listens on every network: anyone who can reach port %d\n", ans.port)
		fmt.Fprintln(w, "can use it, and run anything on this machine as you.")
	}
	fmt.Fprintln(w)
}

// setupChange is what changed that a running Milli must restart for.
type setupChange struct {
	moved       bool // where it listens
	terminalOff bool // the terminal was turned off for other machines: ends the ones open there
}

// saveSetup saves the answers: login.toml first (signing everyone out when the password
// changed; the one that can refuse), then the terminal setting, then config.toml.
func saveSetup(store *settings.Store, ans setupAnswers, before settings.Config, st api.Settings) (setupChange, error) {
	var change setupChange
	if err := store.UpdateLogin(func(l *settings.Login) error {
		switch {
		case ans.password != nil || ans.noPassword:
			setLoginPassword(l, ans.password)
			l.SignOut = signOutMark(api.SignedOutPassword)
		case !l.SetUp():
			return errors.New("the password changed meanwhile: run `milli setup` again")
		}
		return nil
	}); err != nil {
		return change, err
	}
	change.terminalOff = st.Terminal.AllowRemote && !ans.allowRemote
	if st.Terminal.AllowRemote != ans.allowRemote {
		st.Terminal.AllowRemote = ans.allowRemote
		if _, err := store.SaveSettings(st); err != nil {
			return change, err
		}
	}
	host := ans.host
	if host == address.DefaultHost {
		host = "" // the default: keep the file minimal
	}
	if err := store.UpdateConfig(func(c *settings.Config) error {
		c.Host, c.Port, c.PublicURL = host, ans.port, ans.publicURL
		return nil
	}); err != nil {
		return change, err
	}
	change.moved = cmp.Or(before.Host, address.DefaultHost) != ans.host || before.Port != ans.port || before.PublicURL != ans.publicURL
	return change, nil
}

// afterSetup restarts a running Milli when it must, or says how to start it.
func afterSetup(w io.Writer, store *settings.Store, change setupChange) {
	cfg, err := store.Config()
	if err != nil {
		return
	}
	at := instance.Where(store.Dir(), cfg)
	if at.Running {
		switch {
		case change.terminalOff:
			restartRunning(store.Dir(), w)
		case change.moved:
			useConfig(store.Dir(), cfg, w)
		}
		at = instance.Where(store.Dir(), cfg)
		fmt.Fprintf(w, "Milli: %s\n", at.Links()[0])
		return
	}
	fmt.Fprintln(w, "Start Milli with `milli`, or `milli service start` to run it in the background.")
	if !address.IsLocal(cfg.Host) {
		fmt.Fprintf(w, "Other machines reach it if port %d is open in this machine's firewall.\n", cfg.Port)
	}
}

// setupDefaults is `milli setup --defaults`: set up without questions, when not set up yet:
// no password, and where Milli listens as config.toml already says (by default this
// machine only, port 7070), the terminal setting as it is.
func (a *app) setupDefaults(w io.Writer) error {
	store, err := a.store()
	if err != nil {
		return err
	}
	login, err := store.Login()
	if err != nil {
		return err
	}
	if login.SetUp() {
		fmt.Fprintln(w, "Milli is already set up: nothing changed. Run `milli setup` to change it.")
		return nil
	}
	cfg, err := store.Config()
	if err != nil {
		return err
	}
	if cfg.PublicURL != "" {
		return errors.New("config.toml has a domain (public-url), which needs a password: run `milli setup` to choose one")
	}
	st, err := store.Settings()
	if err != nil {
		return err
	}
	ans := setupAnswers{host: cmp.Or(cfg.Host, address.DefaultHost), port: cfg.Port, publicURL: cfg.PublicURL,
		allowRemote: st.Terminal.AllowRemote, noPassword: true}
	change, err := saveSetup(store, ans, cfg, st)
	if err != nil {
		return err
	}
	showSetup(w, ans, false)
	fmt.Fprintln(w, "✓ Saved. Change any of it with `milli setup`.")
	afterSetup(w, store, change)
	return nil
}
