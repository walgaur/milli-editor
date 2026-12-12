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
		Short: "Print the milli link",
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
			for _, l := range at.Links() {
				fmt.Fprintln(cmd.OutOrStdout(), l)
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
