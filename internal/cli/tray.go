package cli

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/spf13/cobra"

	"milli/internal/api"
	"milli/internal/instance"
	"milli/internal/server"
	"milli/internal/service"
	"milli/internal/settings"
	"milli/internal/tray"
)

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
	exe, err := executable()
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

	exe, err := executable()
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if !fromAutostart {
		fmt.Fprintln(cmd.OutOrStdout(), "Milli is in your top bar. Ctrl+C removes it.")
	}
	tray.Run(ctx, tray.Options{
		Controller: &trayController{store: store, exe: exe},
		Exe:        exe,
		Log:        slog.New(slog.NewTextHandler(os.Stderr, nil)),
	})
	return nil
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

func executable() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", fmt.Errorf("find the milli executable: %w", err)
	}
	if real, err := filepath.EvalSymlinks(exe); err == nil {
		exe = real
	}
	return exe, nil
}

// trayController lets the tray read and control this user's Milli.
type trayController struct {
	store *settings.Store
	exe   string
}

func (c *trayController) State() tray.State {
	cfg, err := c.store.Config()
	if err != nil {
		return tray.State{}
	}
	addr := currentAddress(c.store.Dir(), cfg)
	if !addr.running {
		return tray.State{}
	}
	token, err := c.store.Token()
	if err != nil {
		return tray.State{}
	}
	// On this machine, localhost is the link to open, unless milli sits behind a domain.
	link := server.URL(addr.port, token)
	if addr.public != nil {
		link = server.Links(addr.host, addr.port, addr.public, token)[0]
	}
	return tray.State{Running: true, Port: addr.port, Link: link, Runs: c.runs()}
}

// apiBase is where the tray reaches the running Milli's API from this machine.
func apiBase(addr address) string {
	host := "127.0.0.1"
	if ip := net.ParseIP(strings.Trim(addr.host, "[]")); !server.IsLocal(addr.host) && ip != nil && !ip.IsUnspecified() {
		host = addr.host // listening on one specific address only
	}
	return "http://" + net.JoinHostPort(strings.Trim(host, "[]"), strconv.Itoa(addr.port))
}

// apiCall calls the running Milli's API with the access token.
func (c *trayController) apiCall(method, path string, out any) error {
	cfg, err := c.store.Config()
	if err != nil {
		return err
	}
	addr := currentAddress(c.store.Dir(), cfg)
	token, err := c.store.Token()
	if err != nil {
		return err
	}
	req, err := http.NewRequest(method, apiBase(addr)+"/api/v1"+path, nil)
	if err != nil {
		return err
	}
	req.AddCookie(&http.Cookie{Name: "milli_token", Value: token})
	res, err := trayHTTP.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode >= 300 {
		return fmt.Errorf("milli answered %s", res.Status)
	}
	if out == nil {
		return nil
	}
	return json.NewDecoder(res.Body).Decode(out)
}

var trayHTTP = &http.Client{Timeout: 3 * time.Second}

// runs lists the programs running in Milli (none if it can't be asked).
func (c *trayController) runs() []tray.Program {
	var list api.RunList
	if err := c.apiCall(http.MethodGet, "/runs", &list); err != nil {
		return nil
	}
	out := make([]tray.Program, 0, len(list.Runs))
	for _, r := range list.Runs {
		out = append(out, tray.Program{
			ID:        r.ID,
			File:      r.File,
			Folder:    r.Folder,
			Compiling: r.Phase == api.PhaseCompiling,
			Started:   time.UnixMilli(r.StartedAt),
		})
	}
	return out
}

// StopRun stops one program, as the Stop button in the editor does.
func (c *trayController) StopRun(id string) error {
	return c.apiCall(http.MethodPost, "/run/"+url.PathEscape(id)+"/stop", nil)
}

// Start uses the background service when it's set up, so Milli keeps running after the
// tray quits and starts again at login; otherwise it starts `milli serve` detached.
func (c *trayController) Start() error {
	if st, _ := service.Status(); st == "running" || st == "stopped" {
		return service.Control("start")
	}
	cmd := exec.Command(c.exe, "serve")
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }() // reaped if it exits while the tray runs
	return nil
}

// Stop stops the service if Milli runs as one, otherwise asks the running Milli to exit.
func (c *trayController) Stop() error {
	if st, _ := service.Status(); st == "running" {
		return service.Control("stop")
	}
	info, running := instance.Running(c.store.Dir())
	if !running || info.PID <= 0 {
		return nil
	}
	if err := syscall.Kill(info.PID, syscall.SIGTERM); err != nil {
		return fmt.Errorf("stop milli (pid %d): %w", info.PID, err)
	}
	return nil
}

var _ tray.Controller = (*trayController)(nil)
