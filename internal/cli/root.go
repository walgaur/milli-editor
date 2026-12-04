// Package cli defines milli's command-line interface.
package cli

import (
	"fmt"
	"os"

	"github.com/spf13/cobra"

	"milli/internal/language"
	"milli/internal/settings"
)

// app holds what every command needs; built lazily so `milli version` touches nothing.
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
func Execute(version string) int {
	a := &app{version: version, langs: language.MustDefault()}
	root := a.rootCmd()
	if err := root.Execute(); err != nil {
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
