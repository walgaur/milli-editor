package cli

import (
	"cmp"
	"fmt"
	"io"
	"slices"
	"strconv"
	"strings"

	"github.com/spf13/cobra"

	"milli/internal/address"
	"milli/internal/instance"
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
			p, err := address.ParsePort(v)
			if err != nil {
				return err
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
			v, err := address.ParseHost(v)
			if err != nil {
				return err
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
		Short: "Show or change where milli listens (port, host, public-url)",
		Long: "Show or change the settings in config.toml: where milli listens and how it's reached.\n" +
			"A change restarts a running milli. Flags given to `milli serve` override them for\n" +
			"that run. `milli setup` asks for all of them, and the password.",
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
			"  milli config set public-url https://milli.example.com",
		Args: cobra.ExactArgs(2),
		RunE: func(cmd *cobra.Command, args []string) error {
			key, err := findConfigKey(args[0])
			if err != nil {
				return err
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
	l, err := store.Login()
	if err != nil {
		return err
	}
	fmt.Fprintf(w, "%-11s %s\n", "sign-in", signInSummary(l))
	fmt.Fprintf(w, "\nSaved in %s\n", store.ConfigPath())
	return nil
}

// signInSummary says what signing in asks for.
func signInSummary(l settings.Login) string {
	switch {
	case !l.SetUp():
		return "not set up: run `milli setup`"
	case l.Password == nil:
		return "no password (`milli password set` to set one)"
	}
	return "password"
}

func (a *app) configUpdate(w io.Writer, key configKey, change func(*settings.Config) error) error {
	store, err := a.store()
	if err != nil {
		return err
	}
	login, err := store.Login()
	if err != nil {
		return err
	}
	before, err := store.Config()
	if err != nil {
		return err
	}
	if err := store.UpdateConfig(func(c *settings.Config) error {
		if err := change(c); err != nil {
			return err
		}
		// Set up without a password: a domain would open Milli to anyone reaching it.
		// (Not set up yet: setup asks for a password then.)
		if c.PublicURL != "" && login.SetUp() && login.Password == nil {
			return errDomainNeedsPassword
		}
		if *c == before {
			return nil
		}
		if err := canMove(store.Dir(), *c); err != nil {
			//lint:ignore ST1005 printed to the terminal as a whole message
			return fmt.Errorf("%w\nNothing was changed, and Milli keeps running.", err)
		}
		return nil
	}); err != nil {
		return err
	}
	cfg, err := store.Config()
	if err != nil {
		return err
	}
	if cfg == before {
		// Nothing changed: a running Milli keeps going (a restart would stop its programs).
		fmt.Fprintf(w, "%s: %s (unchanged)\n", key.name, key.show(cfg))
		return nil
	}
	fmt.Fprintf(w, "%s: %s\n", key.name, key.show(cfg))
	useConfig(store.Dir(), cfg, w)
	if at := instance.Where(store.Dir(), cfg); key.name == "host" && !address.IsLocal(at.Host) {
		fmt.Fprintf(w, "Allow port %d in this machine's firewall, if you want other machines to reach it.\n", at.Port)
	}
	return nil
}
