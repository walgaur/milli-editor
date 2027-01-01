package cli

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"syscall"

	"github.com/spf13/cobra"

	"milli/internal/instance"
	"milli/internal/service"
	"milli/internal/settings"
	"milli/internal/tray"
	"milli/internal/update"
)

// trayLockFile keeps the tray icon to one per user, like milli.lock does Milli.
const trayLockFile = "tray.lock"

func (a *app) trayCmd() *cobra.Command {
	var autostart string
	var fromAutostart bool
	cmd := &cobra.Command{
		Use:   "tray",
		Short: "Show Milli in the desktop's top bar",
		Long: "Show Milli in the top bar of your desktop (GNOME, KDE, XFCE…): whether it's running,\n" +
			"and one click to open the editor, start or stop it.\n\n" +
			"  milli tray                    show it now (Ctrl+C removes it)\n" +
			"  milli tray --autostart on     show it now and at every login\n" +
			"  milli tray --autostart off    stop showing it at login",
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			switch autostart {
			case "on":
				return a.trayAutostartOn(cmd)
			case "off":
				if err := tray.SetAutostart(false, ""); err != nil {
					return err
				}
				fmt.Fprintln(cmd.OutOrStdout(), "Milli won't be added to the top bar at login any more.")
				return nil
			case "":
				return a.runTray(cmd, fromAutostart)
			default:
				return fmt.Errorf("--autostart takes on or off, not %q", autostart)
			}
		},
	}
	cmd.Flags().StringVar(&autostart, "autostart", "", "on: show Milli in the top bar at every login (and now); off: stop that")
	cmd.Flags().BoolVar(&fromAutostart, "from-autostart", false, "started by the desktop at login")
	_ = cmd.Flags().MarkHidden("from-autostart")
	return cmd
}

func (a *app) trayAutostartOn(cmd *cobra.Command) error {
	if !tray.HasDesktop() {
		return tray.ErrNoDesktop
	}
	exe, err := service.Executable()
	if err != nil {
		return err
	}
	if err := tray.SetAutostart(true, exe); err != nil {
		return err
	}
	out := cmd.OutOrStdout()
	if err := tray.CheckPanel(); err != nil {
		fmt.Fprintf(out, "Milli will be added to the top bar at every login. But: %v\n", err)
		return nil
	}
	// Show it now too, detached from this terminal.
	if !trayRunning() {
		bg := exec.Command(exe, "tray", "--from-autostart")
		bg.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
		if err := bg.Start(); err != nil {
			return fmt.Errorf("start the tray icon: %w", err)
		}
		_ = bg.Process.Release()
	}
	fmt.Fprintln(out, "Milli is in your top bar, and will be at every login.")
	fmt.Fprintln(out, "To stop that: milli tray --autostart off")
	return nil
}

func (a *app) runTray(cmd *cobra.Command, fromAutostart bool) error {
	if fromAutostart {
		// Started by the desktop at login: the panel may not be ready yet, and the icon
		// appears as soon as it is. Without a desktop at all, there's nothing to do.
		if !tray.HasDesktop() {
			return nil
		}
	} else if err := tray.CheckPanel(); err != nil {
		return err
	}
	store, err := a.store()
	if err != nil {
		return err
	}
	lock, err := instance.AcquireNamed(store.Dir(), trayLockFile)
	if errors.As(err, new(*instance.RunningError)) {
		if !fromAutostart {
			fmt.Fprintln(cmd.OutOrStdout(), "Milli is already in the top bar.")
		}
		return nil
	}
	if err != nil {
		return err
	}
	defer lock.Release()

	exe, err := service.Executable()
	if err != nil {
		return err
	}
	if !fromAutostart {
		fmt.Fprintln(cmd.OutOrStdout(), "Milli is in your top bar. Ctrl+C removes it.")
	}
	log, _ := newLogger(os.Stderr)
	if err := tray.RefreshAutostart(exe); err != nil {
		log.Warn("couldn't update the login entry", "err", err)
	}
	// An upgrade replaces the program: the tray restarts as the new version at once.
	ctx, cancel := context.WithCancelCause(cmd.Context())
	defer cancel(nil)
	go restartWhenUpdated(ctx, cancel, update.Watch(ctx, exe, update.Every), exe, nil, log)
	tray.Run(ctx, tray.Options{
		Controller: tray.NewMilli(store, exe),
		Exe:        exe,
		About:      a.about,
		Log:        log,
	})
	return restartIfAsked(ctx, exe, nil)
}

// trayRunning reports whether a tray icon process already runs for this user.
func trayRunning() bool {
	dir, err := settings.DefaultDir()
	if err != nil {
		return false
	}
	lock, err := instance.AcquireNamed(dir, trayLockFile)
	if err != nil {
		return true
	}
	lock.Release()
	return false
}
