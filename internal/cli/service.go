package cli

import (
	"fmt"
	"strings"

	"github.com/spf13/cobra"

	"milli/internal/instance"
	"milli/internal/service"
	"milli/internal/settings"
	"milli/internal/tray"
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
				if action == "start" || action == "restart" {
					if err := a.checkSetUp(); err != nil {
						return err
					}
					if err := checkNotRunningElsewhere(); err != nil {
						return err
					}
				}
				var replaced []string
				var err error
				if action == "install" {
					replaced, err = service.Install()
				} else {
					err = service.Control(action)
				}
				if len(replaced) > 0 {
					fmt.Fprintf(cmd.OutOrStdout(), "These lines of milli.service were changed by hand and are now as Milli writes them\n"+
						"(to keep changes of yours, use `systemctl --user edit milli`):\n  %s\n", strings.Join(replaced, "\n  "))
				}
				if err != nil {
					return err
				}
				fmt.Fprintf(cmd.OutOrStdout(), "milli service: %s done\n", action)
				if action == "install" {
					fmt.Fprintln(cmd.OutOrStdout(), "Start it with: milli service start   (then get the link with: milli url)")
					if tray.HasDesktop() && !tray.AutostartEnabled() {
						fmt.Fprintln(cmd.OutOrStdout(), "Tip: show Milli in your top bar with: milli tray --autostart on")
					}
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
			fmt.Fprintf(cmd.OutOrStdout(), "milli service: %s\n", service.Status())
			return nil
		},
	})
	return cmd
}

// checkSetUp fails before `milli setup` has run: the service would stop at once.
func (a *app) checkSetUp() error {
	store, err := a.store()
	if err != nil {
		return err
	}
	l, err := store.Login()
	if err != nil {
		return err
	}
	if !l.SetUp() {
		return errNotSetUp
	}
	return nil
}

// checkNotRunningElsewhere fails when milli runs outside the service (in a terminal):
// the service would start and exit at once, since only one milli runs per user.
func checkNotRunningElsewhere() error {
	dir, err := settings.DefaultDir()
	if err != nil {
		return err
	}
	info, running := instance.Running(dir)
	if !running {
		return nil
	}
	if service.Status().Active() {
		return nil // that's the service itself
	}
	//lint:ignore ST1005 printed to the terminal as a whole message
	return fmt.Errorf("%w outside the service.\nStop it first (Ctrl+C in its terminal), then run this again.",
		&instance.RunningError{Info: info})
}

func capitalize(s string) string {
	if s == "" {
		return s
	}
	return string(s[0]-'a'+'A') + s[1:]
}
