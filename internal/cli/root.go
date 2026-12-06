// Package cli defines milli's command-line interface: `milli` (= `milli serve`), url,
// config, token, lang, service, tray and version.
//
// Files: root.go (Execute and the command tree), serve.go (starting Milli: settings,
// lock, port, then the parts wired together in build.go), messages.go (what serve prints),
// url.go (url, token), config.go, lang.go, service.go, tray.go.
package cli

import (
	"context"
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"github.com/spf13/cobra"

	"milli/internal/language"
	"milli/internal/settings"
)

// app holds what every command needs. Settings are opened by the commands that use them,
// so `milli version` touches nothing.
type app struct {
	version string
	langs   *language.Registry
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
// stops its programs and terminals and exits. A second Ctrl+C ends it at once.
func Execute(version string) int {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	context.AfterFunc(ctx, stop) // the next signal gets the default handling: exit now

	a := &app{version: version, langs: language.MustDefault()}
	root := a.rootCmd()
	if err := root.ExecuteContext(ctx); err != nil {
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
		a.urlCmd(),
		a.configCmd(),
		a.tokenCmd(),
		a.langCmd(),
		a.serviceCmd(),
		a.trayCmd(),
		a.versionCmd(),
	)
	return root
}

func (a *app) versionCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "version",
		Short: "Print the milli version",
		Args:  cobra.NoArgs,
		Run: func(cmd *cobra.Command, _ []string) {
			fmt.Fprintf(cmd.OutOrStdout(), "milli %s\n", a.version)
		},
	}
}
