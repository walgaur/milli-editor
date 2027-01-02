// Package cli defines milli's command-line interface: `milli` (= `milli serve`), setup,
// url, config, password, signout, lang, service, tray, version and about.
//
// Files: root.go (Execute and the command tree), serve.go (starting Milli: settings,
// lock, port, then the parts wired together in build.go), messages.go (what serve prints),
// setup.go (`milli setup`: where Milli listens, the password), login.go (password,
// signout, with prompt.go asking in the terminal), url.go, config.go, lang.go,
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
	stateDir, err := settings.DefaultStateDir()
	if err != nil {
		return nil, err
	}
	return settings.NewStore(dir, stateDir, a.langs.DefaultFlags())
}

// Execute runs the CLI and returns the process exit code.
//
// Ctrl+C, SIGTERM (how systemd stops the service) or closing the terminal (SIGHUP, unless
// started with nohup) cancels the commands' context: Milli stops its programs and terminals
// and exits. A second Ctrl+C ends it at once. When the
// server or the tray stopped because its program file was replaced (restart.go), the new
// version takes this process's place.
func Execute(build about.Build) int {
	stops := []os.Signal{os.Interrupt, syscall.SIGTERM}
	if !signal.Ignored(syscall.SIGHUP) {
		stops = append(stops, syscall.SIGHUP)
	}
	ctx, stop := signal.NotifyContext(context.Background(), stops...)
	defer stop()
	context.AfterFunc(ctx, stop) // the next signal gets the default handling: exit now

	a := &app{about: about.Info(build), langs: language.MustDefault()}
	root := a.rootCmd()
	err := root.ExecuteContext(ctx)
	if r, ok := errors.AsType[*restartError](err); ok {
		if ctx.Err() != nil {
			return 0 // told to stop meanwhile: the temporary files' cleaner deletes them
		}
		stop()
		err = fmt.Errorf("restart milli: %w", update.Restart(r.exe)) // returns only on failure
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "milli:", err)
		return 1
	}
	return 0
}

// errRoot: Milli runs whatever the page asks for as whoever started it, so not as root.
var errRoot = errors.New("refusing to run as root: start Milli as your own user, without sudo")

// euid is the effective user id (a variable for tests).
var euid = os.Geteuid

// rootFree are the commands that only print, so root may run them.
var rootFree = map[string]bool{"version": true, "about": true, "help": true}

func (a *app) rootCmd() *cobra.Command {
	var opts serveOptions
	root := &cobra.Command{
		Use:           "milli",
		Short:         "A local, browser-based code runner",
		Long:          "milli serves a fast web editor on localhost and runs one file at a time\nwith the compilers and interpreters installed on this machine.",
		SilenceUsage:  true,
		SilenceErrors: true,
		Args:          cobra.NoArgs,
		PersistentPreRunE: func(cmd *cobra.Command, _ []string) error {
			if euid() == 0 && !rootFree[cmd.Name()] {
				return errRoot
			}
			return nil
		},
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
		a.signoutCmd(),
		a.langCmd(),
		a.serviceCmd(),
		a.trayCmd(),
		a.versionCmd(),
		a.aboutCmd(),
	)
	return root
}
