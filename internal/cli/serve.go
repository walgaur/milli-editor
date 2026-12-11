package cli

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"os"
	"strings"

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
	mode      string
	webDir    string
}

func (o *serveOptions) bind(cmd *cobra.Command) {
	cmd.Flags().IntVar(&o.port, "port", 0, "port to listen on (default from config.toml, else 7070)")
	cmd.Flags().StringVar(&o.host, "host", "",
		"address to listen on: 0.0.0.0 makes milli reachable from other machines (default from config.toml, else 127.0.0.1)")
	cmd.Flags().StringVar(&o.publicURL, "public-url", "",
		"address users open when milli is behind a domain or reverse proxy, e.g. https://milli.example.com (default from config.toml)")
	cmd.Flags().StringVar(&o.mode, "mode", "",
		"who may use milli: private (the link with the token) or public (a password, for the internet) (default from config.toml, else private)")
	cmd.Flags().StringVar(&o.webDir, "web-dir", os.Getenv("MILLI_WEB_DIR"),
		"serve the frontend from this folder instead of the embedded copy (env MILLI_WEB_DIR)")
}

func (a *app) serveCmd() *cobra.Command {
	var opts serveOptions
	cmd := &cobra.Command{
		Use:   "serve",
		Short: "Start the milli server and print its link",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			return a.serve(cmd.Context(), opts)
		},
	}
	opts.bind(cmd)
	return cmd
}

// serve starts Milli and runs it until ctx ends (Ctrl+C, SIGTERM): where to listen (flags
// over config.toml), the one-per-user lock and the port, then every part (build.go), then
// the HTTP server. Programs and terminals are stopped before it returns. When the program
// file is replaced (an upgrade), it stops once no program is running and returns a
// restartError: the new version then starts in its place (restart.go).
func (a *app) serve(ctx context.Context, opts serveOptions) error {
	log := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))

	store, err := a.store()
	if err != nil {
		return err
	}
	at, err := listenAddress(store, opts)
	if err != nil {
		return err
	}
	if at.PublicMode {
		if err := a.readyForPublic(ctx, store); err != nil {
			return err
		}
	}
	token, err := store.Token()
	if err != nil {
		return err
	}
	lock, ln, err := claim(store.Dir(), at, token, log)
	if err != nil {
		return err
	}
	defer lock.Release()
	defer ln.Close()
	if at.PublicMode {
		// Links and cookies from private mode stop working: public mode signs in with the
		// password. The tray and the CLI read the new token from its file.
		if token, err = store.RegenerateToken(); err != nil {
			return err
		}
	}

	parts, err := a.build(store, at, opts.webDir, log)
	defer parts.close()
	if err != nil {
		return err
	}

	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	exe, err := service.Executable()
	if err == nil {
		go restartWhenUpdated(ctx, cancel, update.Watch(ctx, exe, update.Every), exe, parts.idle, log)
	} else {
		log.Warn("won't restart by itself after an upgrade", "err", err)
	}
	err = parts.server.Serve(ctx, ln, func() { printStartup(at, token) })
	err = restartIfUpdated(ctx, exe, err)
	if _, ok := errors.AsType[*restartError](err); ok {
		parts.keepTemporary() // not a stop: the new version takes the temporary files over
	}
	return err
}

// listenAddress is where to listen (and the mode): the flags, else config.toml, else the
// defaults. Milli never picks a port by itself: a busy port is an error that says what to do.
func listenAddress(store *settings.Store, opts serveOptions) (instance.Address, error) {
	cfg, err := store.Config()
	if err != nil {
		return instance.Address{}, err
	}
	at := instance.Address{Port: cfg.Port, Host: cmp.Or(opts.host, cfg.Host, address.DefaultHost), PublicMode: cfg.Public()}
	switch strings.ToLower(opts.mode) {
	case "":
	case settings.ModePrivate:
		at.PublicMode = false
	case settings.ModePublic:
		at.PublicMode = true
	default:
		return at, fmt.Errorf("--mode must be private or public, not %q", opts.mode)
	}
	if opts.port != 0 {
		if opts.port < 1 || opts.port > 65535 {
			return at, fmt.Errorf("--port must be a number from 1 to 65535, not %d", opts.port)
		}
		at.Port = opts.port
	}
	at.Public, err = address.ParsePublicURL(cmp.Or(opts.publicURL, cfg.PublicURL))
	return at, err
}

// claim takes the one-per-user lock (before touching the workspace or the port), then
// the port, and records the address in the lock file for `milli url` and the tray.
func claim(dir string, at instance.Address, token string, log *slog.Logger) (*instance.Lock, net.Listener, error) {
	lock, err := instance.Acquire(dir)
	if running, ok := errors.AsType[*instance.RunningError](err); ok {
		return nil, nil, alreadyRunning(running, token)
	}
	if err != nil {
		return nil, nil, err
	}
	ln, err := address.Listen(at.Host, at.Port)
	if err != nil {
		lock.Release()
		switch {
		case errors.Is(err, address.ErrPortInUse):
			return nil, nil, portInUse(at.Host, at.Port)
		case errors.Is(err, address.ErrNotLocalAddress):
			return nil, nil, notLocalAddress(at.Host)
		}
		return nil, nil, err
	}
	info := instance.Info{Port: at.Port, Host: at.Host}
	if at.PublicMode {
		info.Mode = settings.ModePublic
	}
	if at.Public != nil {
		info.PublicURL = at.Public.String()
	}
	if err := lock.Record(info); err != nil {
		log.Warn("couldn't record the address in the lock file", "err", err)
	}
	return lock, ln, nil
}

// errPublicNotSetUp: public mode was asked for, but nobody can sign in yet, and there's no
// terminal to set it up in (the service).
var errPublicNotSetUp = errors.New("public mode isn't set up yet: run `milli config set mode public`")

// readyForPublic makes sure public mode has a password before Milli starts in it: in a
// terminal it walks through the setup, otherwise (the service) Milli doesn't start.
func (a *app) readyForPublic(ctx context.Context, store *settings.Store) error {
	l, err := store.Login()
	if err != nil {
		return err
	}
	if l.Password != nil {
		return nil
	}
	p, err := terminalPrompter(ctx, os.Stdout)
	if err != nil {
		return errPublicNotSetUp
	}
	fmt.Fprintln(p.out, "Public mode isn't set up yet.")
	fmt.Fprintln(p.out)
	if err := setUpPublic(p, store, accountName()); err != nil {
		if errors.Is(err, errCancelled) {
			return errPublicNotSetUp
		}
		return err
	}
	fmt.Fprintln(p.out)
	return nil
}
