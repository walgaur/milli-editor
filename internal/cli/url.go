package cli

import (
	"fmt"

	"github.com/spf13/cobra"

	"milli/internal/instance"
)

func (a *app) urlCmd() *cobra.Command {
	var port int
	cmd := &cobra.Command{
		Use:   "url",
		Short: "Print the milli link (with the access token, in private mode)",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			store, err := a.store()
			if err != nil {
				return err
			}
			cfg, err := store.Config()
			if err != nil {
				return err
			}
			at := instance.Where(store.Dir(), cfg)
			if port != 0 {
				at.Port = port
			}
			token, err := store.Token()
			if err != nil {
				return err
			}
			for _, l := range at.Links(token) {
				fmt.Fprintln(cmd.OutOrStdout(), l)
			}
			if at.PublicMode {
				fmt.Fprintln(cmd.ErrOrStderr(), "(public mode: opening it asks for the password)")
			}
			if !at.Running {
				fmt.Fprintln(cmd.ErrOrStderr(), "(milli isn't running: start it with `milli serve` or `milli service start`)")
			}
			return nil
		},
	}
	cmd.Flags().IntVar(&port, "port", 0, "port to put in the link (default: the running milli's, else config.toml's)")
	return cmd
}

func (a *app) tokenCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "token",
		Short: "Manage the access token",
	}
	cmd.AddCommand(&cobra.Command{
		Use:   "regenerate",
		Short: "Create a new access token (invalidates old links)",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			store, err := a.store()
			if err != nil {
				return err
			}
			cfg, err := store.Config()
			if err != nil {
				return err
			}
			token, err := store.RegenerateToken()
			if err != nil {
				return err
			}
			fmt.Fprintf(cmd.OutOrStdout(), "New link: %s\n", instance.Where(store.Dir(), cfg).Links(token)[0])
			return nil
		},
	})
	return cmd
}
