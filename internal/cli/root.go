// Package cli defines milli's command-line interface: `milli` (= `milli serve`), setup,
// url, config, password, totp, signout, lang, service, tray, version and about.
//
// Files: root.go (Execute and the command tree), serve.go (starting Milli: settings,
// lock, port, then the parts wired together in build.go), messages.go (what serve prints),
// setup.go (`milli setup`: where Milli listens, the password, TOTP), login.go (password,
// totp, signout, with prompt.go asking in the terminal), url.go, config.go, lang.go,
// service.go, tray.go, about.go (version, about), restart.go (restarting in place: a new
// version of the program file, or new settings).
package cli

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"github.com/spf13/cobra"

	"milli/internal/about"
	"milli/internal/api"
	"milli/internal/language"
	"milli/internal/settings"
	"milli/internal/update"
)

// app holds what every command needs. Settings are opened by the commands that use them,
// so `milli version` touches nothing.
type app struct {
	about api.About
	langs *language.Registry
}

func (a *app) store() (*settings.Store, error) {
	dir, err := settings.DefaultDir()
	if err != nil {
		return nil, err
	}
	return settings.NewStore(dir, a.langs.DefaultFlags())
}

// Execute runs the CLI and returns the process exit code.
//
// Ctrl+C or SIGTERM (how systemd stops the service) cancels the commands' context: Milli
// stops its programs and terminals and exits. A second Ctrl+C ends it at once. When the
// server or the tray stopped because its program file was replaced (restart.go), the new
// version takes this process's place.
func Execute(build about.Build) int {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	context.AfterFunc(ctx, stop) // the next signal gets the default handling: exit now

	a := &app{about: about.Info(build), langs: language.MustDefault()}
	root := a.rootCmd()
	err := root.ExecuteContext(ctx)
	if r, ok := errors.AsType[*restartError](err); ok {
		stop()
		err = fmt.Errorf("restart milli: %w", update.Restart(r.exe)) // returns only on failure
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "milli:", err)
		return 1
	}
	return 0
}

func (a *app) rootCmd() *cobra.Command {
	var opts serveOptions
	root := &cobra.Command{
		Use:           "milli",
		Short:         "A local, browser-based code runner",
		Long:          "milli serves a fast web editor on localhost and runs one file at a time\nwith the compilers and interpreters installed on this machine.",
		SilenceUsage:  true,
		SilenceErrors: true,
		Args:          cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			return a.serve(cmd.Context(), opts)
		},
	}
	opts.bind(root)
	root.AddCommand(
		a.serveCmd(),
		a.setupCmd(),
		a.urlCmd(),
		a.configCmd(),
		a.passwordCmd(),
		a.totpCmd(),
		a.signoutCmd(),
		a.langCmd(),
		a.serviceCmd(),
		a.trayCmd(),
		a.versionCmd(),
		a.aboutCmd(),
	)
	return root
}
