package cli

import (
	"fmt"

	"github.com/spf13/cobra"

	"milli/internal/service"
)

func (a *app) serviceCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "service",
		Short: "Run milli in the background as a per-user service",
	}
	for _, action := range service.Actions {
		cmd.AddCommand(&cobra.Command{
			Use:   action,
			Short: fmt.Sprintf("%s the milli background service", capitalize(action)),
			Args:  cobra.NoArgs,
			RunE: func(cmd *cobra.Command, _ []string) error {
				if err := service.Control(action); err != nil {
					return err
				}
				fmt.Fprintf(cmd.OutOrStdout(), "milli service: %s done\n", action)
				if action == "install" {
					fmt.Fprintln(cmd.OutOrStdout(), "Start it with: milli service start   (then get the link with: milli url)")
				}
				return nil
			},
		})
	}
	cmd.AddCommand(&cobra.Command{
		Use:   "status",
		Short: "Show whether the background service is installed and running",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			st, err := service.Status()
			if err != nil {
				return err
			}
			fmt.Fprintf(cmd.OutOrStdout(), "milli service: %s\n", st)
			return nil
		},
	})
	return cmd
}

func capitalize(s string) string {
	if s == "" {
		return s
	}
	return string(s[0]-'a'+'A') + s[1:]
}
