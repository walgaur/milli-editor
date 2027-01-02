package cli

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"

	"github.com/spf13/cobra"

	"milli/internal/address"
	"milli/internal/instance"
	"milli/internal/service"
	"milli/internal/settings"
	"milli/internal/update"
)

type serveOptions struct {
	port      int
	host      string
	publicURL string
	webDir    string
}

// flags tells which parts of the address these options give.
func (o *serveOptions) flags() instance.Flags {
	return instance.Flags{Port: o.port != 0, Host: o.host != "", PublicURL: o.publicURL != ""}
}

func (o *serveOptions) bind(cmd *cobra.Command) {
	cmd.Flags().IntVar(&o.port, "port", 0, "port to listen on (default from config.toml, else 7070)")
	cmd.Flags().StringVar(&o.host, "host", "",
		"address to listen on: 0.0.0.0 makes milli reachable from other machines (default from config.toml, else 127.0.0.1)")
	cmd.Flags().StringVar(&o.publicURL, "public-url", "",
		"address users open when milli is behind a domain or reverse proxy, e.g. https://milli.example.com (default from config.toml)")
	cmd.Flags().StringVar(&o.webDir, "web-dir", os.Getenv("MILLI_WEB_DIR"),
		"serve the frontend from this folder instead of the embedded copy (env MILLI_WEB_DIR)")
}

func (a *app) serveCmd() *cobra.Command {
	var opts serveOptions
	cmd := &cobra.Command{
		Use:   "serve",
		Short: "Start the milli server and print its link (after `milli setup`)",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			return a.serve(cmd.Context(), opts)
		},
	}
	opts.bind(cmd)
	return cmd
}

// serve starts Milli and runs it until ctx ends (Ctrl+C, SIGTERM): it must be set up
// (`milli setup`), then where to listen (flags over config.toml), the one-per-user lock
// and the port, then every part (build.go), then the HTTP server. Programs and terminals
// are stopped before it returns. When the program file is replaced (an upgrade), it stops
// once no program is running, and when `milli setup` or `milli config set` changed the
// settings (restartSignal), at once; it returns a restartError and starts again in its
// place (restart.go).
func (a *app) serve(ctx context.Context, opts serveOptions) error {
	log, recent := newLogger(os.Stderr)
	if refreshServiceUnit(log) {
		return nil // systemd starts Milli again, with the new unit
	}
	restartSignals, stopListening := listenForRestart()
	defer stopListening()

	store, err := a.store()
	if err != nil {
		return err
	}
	login, err := store.Login()
	if err != nil {
		return err
	}
	if !login.SetUp() {
		return errNotSetUp
	}
	at, err := listenAddress(store, opts)
	if err != nil {
		return err
	}
	if at.Public != nil && login.Password == nil {
		return errDomainNeedsPassword
	}
	if _, err := store.Token(); err != nil { // the tray's, made the first time
		return err
	}
	lock, lns, err := claim(store.Dir(), at, opts.flags(), log)
	if err != nil {
		return err
	}
	defer lock.Release()
	defer lns.Close()

	parts, err := a.build(store, at, opts.webDir, log, recent)
	defer parts.close()
	if err != nil {
		return err
	}

	stop := ctx // ends only for a stop
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	exe, err := service.Executable()
	if err == nil {
		setUp := func() bool { l, err := store.Login(); return err == nil && l.SetUp() }
		go restartWhenReady(ctx, cancel, update.Watch(ctx, exe, update.Every), exe, parts.idle, setUp, log)
		go restartOnSignal(ctx, cancel, restartSignals, log)
	} else {
		log.Warn("won't restart by itself after an upgrade or a change of settings", "err", err)
		go func() {
			select {
			case <-ctx.Done():
			case <-restartSignals:
				log.Warn("the settings changed, but Milli can't restart by itself: restart it to use them")
			}
		}()
	}
	err = parts.server.Serve(ctx, lns, func() { printStartup(at, login.Password != nil, a.about.Version) })
	if stop.Err() == nil { // a stop that came while it ended to restart wins
		err = restartIfAsked(ctx, exe, err)
	}
	if _, ok := errors.AsType[*restartError](err); ok {
		parts.keepTemporary() // not a stop: the new version takes the temporary files over
	}
	return err
}

// errNotSetUp: Milli starts only once `milli setup` has run (it decides the password).
var errNotSetUp = errors.New("not set up yet: run `milli setup` first (`milli setup --defaults` sets it up without questions)")

// errDomainNeedsPassword: behind a domain (a reverse proxy), anyone who reaches the proxy
// reaches Milli, so it needs a password. Without one, only the user running Milli on this
// machine can use it (the server checks who opened each connection).
var errDomainNeedsPassword = errors.New("a domain (public-url) needs a password: " +
	"set one with `milli password set`, or remove the domain with `milli config unset public-url`")

// listenAddress is where to listen: the flags, else config.toml, else the defaults. Milli
// never picks a port by itself: a busy port is an error that says what to do.
func listenAddress(store *settings.Store, opts serveOptions) (instance.Address, error) {
	cfg, err := store.Config()
	if err != nil {
		return instance.Address{}, err
	}
	at := instance.Address{Port: cfg.Port, Host: cmp.Or(cfg.Host, address.DefaultHost)}
	if opts.host != "" {
		if at.Host, err = address.ParseHost(opts.host); err != nil {
			return at, fmt.Errorf("--host: %w", err)
		}
	}
	if opts.port != 0 {
		if !address.ValidPort(opts.port) {
			return at, fmt.Errorf("--port must be a number from 1 to 65535, not %d", opts.port)
		}
		at.Port = opts.port
	}
	at.Public, err = address.ParsePublicURL(cmp.Or(opts.publicURL, cfg.PublicURL))
	return at, err
}

// claim takes the one-per-user lock (before touching the workspace or the port), then
// the port, and records the address in the lock file for `milli url` and the tray.
func claim(dir string, at instance.Address, flags instance.Flags, log *slog.Logger) (*instance.Lock, address.Listeners, error) {
	lock, err := instance.Acquire(dir)
	if running, ok := errors.AsType[*instance.RunningError](err); ok {
		return nil, nil, alreadyRunning(running)
	}
	if err != nil {
		return nil, nil, err
	}
	lns, err := address.Listen(at.Host, at.Port)
	if err != nil {
		lock.Release()
		if busy, ok := errors.AsType[*address.PortInUseError](err); ok {
			return nil, nil, portInUse(at.Host, at.Port, busy.Addr)
		}
		if errors.Is(err, address.ErrNotLocalAddress) {
			return nil, nil, notLocalAddress(at.Host)
		}
		return nil, nil, err
	}
	info := instance.Info{Port: at.Port, Host: at.Host, Flags: flags}
	if at.Public != nil {
		info.PublicURL = at.Public.String()
	}
	if err := lock.Record(info); err != nil {
		log.Warn("couldn't record the address in the lock file", "err", err)
	}
	return lock, lns, nil
}

// refreshServiceUnit brings the service's unit up to date when Milli runs as the service
// (a newer Milli may need new settings in it). When it must run differently, that applies
// only from a start, so it asks systemd for one and reports true.
func refreshServiceUnit(log *slog.Logger) bool {
	if !service.InService() {
		return false
	}
	restart, replaced, err := service.Refresh()
	if len(replaced) > 0 {
		log.Warn("milli.service was updated, and these lines changed by hand are now as Milli writes them; "+
			"to keep changes of yours, use `systemctl --user edit milli`", "lines", replaced)
	}
	if err != nil {
		log.Warn("couldn't update the service's unit", "err", err)
		return false
	}
	if !restart {
		return false
	}
	if err := service.RestartLater(); err != nil {
		log.Warn("updated the service's unit; it applies from the next restart", "err", err)
		return false
	}
	log.Info("updated the service's unit; restarting with it")
	return true
}
