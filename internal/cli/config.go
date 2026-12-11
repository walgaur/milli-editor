package cli

import (
	"cmp"
	"errors"
	"fmt"
	"io"
	"net"
	"slices"
	"strconv"
	"strings"

	"github.com/spf13/cobra"

	"milli/internal/address"
	"milli/internal/instance"
	"milli/internal/service"
	"milli/internal/settings"
)

// configKey is one setting in config.toml that `milli config` can show, set and unset.
type configKey struct {
	name  string
	about string
	show  func(settings.Config) string
	set   func(*settings.Config, string) error
	unset func(*settings.Config)
}

var configKeys = []configKey{
	{
		name:  "port",
		about: "port to listen on (default 7070)",
		show:  func(c settings.Config) string { return strconv.Itoa(c.Port) },
		set: func(c *settings.Config, v string) error {
			p, err := strconv.Atoi(v)
			if err != nil || p < 1 || p > 65535 {
				return fmt.Errorf("port must be a number from 1 to 65535, not %q", v)
			}
			c.Port = p
			return nil
		},
		unset: func(c *settings.Config) { c.Port = settings.DefaultPort },
	},
	{
		name:  "host",
		about: "address to listen on: 127.0.0.1 = this machine only (default), 0.0.0.0 = reachable from other machines",
		show: func(c settings.Config) string {
			if address.IsLocal(c.Host) {
				return cmp.Or(c.Host, address.DefaultHost) + "  (this machine only)"
			}
			return c.Host + "  (reachable from other machines)"
		},
		set: func(c *settings.Config, v string) error {
			v = strings.ToLower(strings.Trim(v, "[]"))
			if v != "localhost" && net.ParseIP(v) == nil {
				return fmt.Errorf("host must be an IP address such as 0.0.0.0 or 127.0.0.1, not %q", v)
			}
			c.Host = v
			if v == address.DefaultHost {
				c.Host = "" // the default: keep the file minimal
			}
			return nil
		},
		unset: func(c *settings.Config) { c.Host = "" },
	},
	{
		name:  "public-url",
		about: "address users open when milli is behind a domain or reverse proxy, e.g. https://milli.example.com",
		show: func(c settings.Config) string {
			return cmp.Or(c.PublicURL, "(not set)")
		},
		set: func(c *settings.Config, v string) error {
			u, err := address.ParsePublicURL(v)
			if err != nil {
				return err
			}
			if u == nil {
				return fmt.Errorf("give a URL such as https://milli.example.com, or use `milli config unset public-url`")
			}
			c.PublicURL = u.String()
			return nil
		},
		unset: func(c *settings.Config) { c.PublicURL = "" },
	},
	{
		name:  "mode",
		about: "who may use milli: private = the link with the token (default), public = a password (and TOTP), for the internet",
		show: func(c settings.Config) string {
			if c.Public() {
				return "public  (signing in needs the password)"
			}
			return "private  (the link with the token opens milli)"
		},
		set: func(c *settings.Config, v string) error {
			switch strings.ToLower(v) {
			case settings.ModePrivate:
				c.Mode = "" // the default: keep the file minimal
			case settings.ModePublic:
				c.Mode = settings.ModePublic
			default:
				return fmt.Errorf("mode must be private or public, not %q", v)
			}
			return nil
		},
		unset: func(c *settings.Config) { c.Mode = "" },
	},
}

// findConfigKey accepts the key as shown, or as written in config.toml (public_url).
func findConfigKey(name string) (configKey, error) {
	n := strings.NewReplacer("_", "-", "publicurl", "public-url").Replace(strings.ToLower(name))
	i := slices.IndexFunc(configKeys, func(k configKey) bool { return k.name == n })
	if i < 0 {
		names := make([]string, len(configKeys))
		for j, k := range configKeys {
			names[j] = k.name
		}
		return configKey{}, fmt.Errorf("unknown setting %q: use one of %s", name, strings.Join(names, ", "))
	}
	return configKeys[i], nil
}

func (a *app) configCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "config",
		Short: "Show or change milli's settings (port, host, public-url, mode)",
		Long: "Show or change the settings in config.toml: where milli listens and how it's reached.\n" +
			"They apply the next time milli starts, including as a service. Flags given to\n" +
			"`milli serve` override them for that run.",
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error { return a.configShow(cmd.OutOrStdout()) },
	}
	cmd.AddCommand(&cobra.Command{
		Use:   "show",
		Short: "Show the settings",
		Args:  cobra.NoArgs,
		RunE:  func(cmd *cobra.Command, _ []string) error { return a.configShow(cmd.OutOrStdout()) },
	})
	cmd.AddCommand(&cobra.Command{
		Use:   "set <setting> <value>",
		Short: "Change a setting",
		Long:  "Change a setting:\n" + configKeyHelp(),
		Example: "  milli config set host 0.0.0.0\n" +
			"  milli config set port 8080\n" +
			"  milli config set public-url https://milli.example.com\n" +
			"  milli config set mode public",
		Args: cobra.ExactArgs(2),
		RunE: func(cmd *cobra.Command, args []string) error {
			key, err := findConfigKey(args[0])
			if err != nil {
				return err
			}
			if key.name == "mode" && strings.EqualFold(args[1], settings.ModePublic) {
				return a.switchToPublic(cmd, key)
			}
			return a.configUpdate(cmd.OutOrStdout(), key, func(c *settings.Config) error { return key.set(c, args[1]) })
		},
	})
	cmd.AddCommand(&cobra.Command{
		Use:     "unset <setting>",
		Short:   "Put a setting back to its default",
		Long:    "Put a setting back to its default:\n" + configKeyHelp(),
		Example: "  milli config unset host",
		Args:    cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			key, err := findConfigKey(args[0])
			if err != nil {
				return err
			}
			return a.configUpdate(cmd.OutOrStdout(), key, func(c *settings.Config) error { key.unset(c); return nil })
		},
	})
	return cmd
}

func configKeyHelp() string {
	var b strings.Builder
	for _, k := range configKeys {
		fmt.Fprintf(&b, "  %-11s %s\n", k.name, k.about)
	}
	return b.String()
}

func (a *app) configShow(w io.Writer) error {
	store, err := a.store()
	if err != nil {
		return err
	}
	cfg, err := store.Config()
	if err != nil {
		return err
	}
	for _, k := range configKeys {
		fmt.Fprintf(w, "%-11s %s\n", k.name, k.show(cfg))
	}
	if cfg.Public() {
		l, err := store.Login()
		if err != nil {
			return err
		}
		fmt.Fprintf(w, "%-11s %s\n", "sign-in", signInSummary(l))
	}
	fmt.Fprintf(w, "\nSaved in %s\n", store.ConfigPath())
	return nil
}

// signInSummary says what signing in asks for, in public mode.
func signInSummary(l settings.Login) string {
	switch {
	case l.Password == nil:
		return "not set up: run `milli config set mode public`"
	case l.TOTP == nil:
		return "password (TOTP is off: `milli totp setup`)"
	}
	return "password + TOTP"
}

// switchToPublic is `milli config set mode public`: it walks through the password and
// TOTP first (keeping what's already set up), and switches only once that's done.
func (a *app) switchToPublic(cmd *cobra.Command, key configKey) error {
	store, p, err := a.loginTools(cmd)
	if err != nil {
		if errors.Is(err, errNoTerminal) {
			return errors.New("switching to public mode asks for a password: run it in a terminal")
		}
		return err
	}
	cfg, err := store.Config()
	if err != nil {
		return err
	}
	if l, err := store.Login(); err == nil && cfg.Public() && l.Password != nil {
		fmt.Fprintln(p.out, "Milli is already in public mode.")
		fmt.Fprintln(p.out, "Change the password with `milli password set`, TOTP with `milli totp setup` or `milli totp off`.")
		return nil
	}
	if err := setUpPublic(p, store, accountName()); err != nil {
		if errors.Is(err, errCancelled) {
			return errors.New("cancelled: Milli stays in private mode (anything already saved is kept)")
		}
		return err
	}
	fmt.Fprintln(p.out)
	if err := a.configUpdate(p.out, key, func(c *settings.Config) error { return key.set(c, settings.ModePublic) }); err != nil {
		return err
	}
	fmt.Fprintln(p.out, "✓ Milli is in public mode: opening it asks for the password. Old links with a token stop working.")
	fmt.Fprintln(p.out, "For HTTPS, put a reverse proxy (Caddy or nginx) in front:")
	fmt.Fprintln(p.out, guideRemote)
	return nil
}

func (a *app) configUpdate(w io.Writer, key configKey, change func(*settings.Config) error) error {
	store, err := a.store()
	if err != nil {
		return err
	}
	if err := store.UpdateConfig(change); err != nil {
		return err
	}
	cfg, err := store.Config()
	if err != nil {
		return err
	}
	fmt.Fprintf(w, "%s: %s\n", key.name, key.show(cfg))
	if key.name == "host" && !address.IsLocal(cfg.Host) {
		fmt.Fprintf(w, "Allow port %d in this machine's firewall. For HTTPS, see `milli config set public-url`.\n", cfg.Port)
	}
	if _, running := instance.Running(store.Dir()); running {
		if service.Status().Active() {
			fmt.Fprintln(w, "milli is running as a service: `milli service restart` to use the new setting.")
		} else {
			fmt.Fprintln(w, "milli is running: restart it (Ctrl+C, then `milli`) to use the new setting.")
		}
	}
	return nil
}
