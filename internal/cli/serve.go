package cli

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"time"

	"github.com/spf13/cobra"

	"milli/internal/fonts"
	"milli/internal/instance"
	"milli/internal/process"
	"milli/internal/runner"
	"milli/internal/server"
	"milli/internal/service"
	"milli/internal/sysinfo"
	"milli/internal/testcases"
	"milli/internal/toolchain"
	"milli/internal/webui"
	"milli/internal/workspace"
)

const toolchainCacheTTL = 15 * time.Second

type serveOptions struct {
	port   int
	webDir string
}

func (o *serveOptions) bind(cmd *cobra.Command) {
	cmd.Flags().IntVar(&o.port, "port", 0, "port to listen on (default from config.json, else 7070)")
	cmd.Flags().StringVar(&o.webDir, "web-dir", os.Getenv("MILLI_WEB_DIR"),
		"serve the frontend from this folder instead of the embedded copy (env MILLI_WEB_DIR)")
}

func (a *app) serveCmd() *cobra.Command {
	var opts serveOptions
	cmd := &cobra.Command{
		Use:   "serve",
		Short: "Start the milli server and print its link",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			return a.serve(cmd.Context(), opts)
		},
	}
	opts.bind(cmd)
	return cmd
}

// serve wires every component together and runs the HTTP server.
func (a *app) serve(_ context.Context, opts serveOptions) error {
	return service.Run(func(ctx context.Context) error {
		log := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))

		store, err := a.store()
		if err != nil {
			return err
		}
		cfg, err := store.Config()
		if err != nil {
			return err
		}
		port := cfg.Port
		if opts.port != 0 {
			port = opts.port
		}
		token, err := store.Token()
		if err != nil {
			return err
		}

		// One milli per user: check before touching the workspace or the port.
		lock, err := instance.Acquire(store.Dir())
		var running *instance.RunningError
		if errors.As(err, &running) {
			return alreadyRunning(running, token)
		}
		if err != nil {
			return err
		}
		defer lock.Release()

		ln, err := server.Listen(port)
		if errors.Is(err, server.ErrPortInUse) {
			return portInUse(port, store.Dir())
		}
		if err != nil {
			return err
		}
		defer ln.Close()
		if err := lock.Record(port); err != nil {
			log.Warn("couldn't record the port in the lock file", "err", err)
		}

		detector := toolchain.NewDetector(toolchainCacheTTL)
		run, err := runner.New(runner.Config{
			Languages: a.langs,
			Detector:  detector,
			Settings:  store,
			Process:   process.NewRunner(),
		})
		if err != nil {
			return err
		}

		watcher, err := workspace.NewWatcher(log)
		if err != nil {
			return err
		}
		defer watcher.Close()
		ws := workspace.NewService(store, watcher)
		if dir, err := testcases.DefaultDir(); err == nil {
			// Cases used to live in the cache folder; bring them over once.
			if old, err := testcases.OldDir(); err == nil {
				if n, err := testcases.MoveOld(old, dir); err != nil {
					log.Warn("couldn't move test cases from the old folder", "from", old, "err", err)
				} else if n > 0 {
					log.Info("moved test cases to the data folder", "count", n, "to", dir)
				}
			}
			ws.SetTestCases(testcases.NewStore(dir))
		} else {
			log.Warn("test cases won't be kept", "err", err)
		}
		if err := ws.Init(); err != nil {
			return fmt.Errorf("open workspace: %w", err)
		}
		// Temporary files exist only while milli runs.
		defer func() {
			n, err := ws.Close()
			switch {
			case err != nil:
				log.Warn("couldn't delete the temporary files", "err", err)
			case n > 0:
				fmt.Printf("milli stopped: deleted %d temporary file(s)\n", n)
			}
		}()

		ui, err := webui.New(opts.webDir)
		if err != nil {
			return err
		}

		srv := server.New(server.Config{
			Port:      port,
			Token:     store.CurrentToken,
			Version:   a.version,
			OS:        runtime.GOOS,
			Languages: toolchain.NewCatalog(a.langs, detector),
			Settings:  store,
			Runner:    run,
			System:    sysinfo.NewSampler(ws.Root),
			Runs:      sysinfo.NewRunsFeed(run),
			Workspace: ws,
			Fonts:     fonts.NewCatalog(),
			WebUI:     ui,
			Log:       log,
		})
		return srv.Serve(ctx, ln, func() {
			fmt.Printf("milli running at %s\n", server.URL(port, token))
		})
	})
}

// alreadyRunning explains that this user's milli is running and how to reach or stop it.
func alreadyRunning(r *instance.RunningError, token string) error {
	where := "Run `milli url` for its link."
	if r.Info.Port != 0 {
		where = "Its link: " + server.URL(r.Info.Port, token)
	}
	return fmt.Errorf("%w\n%s\nTo start a new one, stop it first: Ctrl+C in its terminal, or `milli service stop`.",
		r, where)
}

// portInUse explains that another program has the port and how to choose another one.
func portInUse(port int, configDir string) error {
	other := "<port>"
	if p := server.FreePort(port); p != 0 {
		other = strconv.Itoa(p)
	}
	return fmt.Errorf("port %d is already in use by another program.\n"+
		"Start milli on another port:  milli serve --port %s\n"+
		"To always use that port, set \"port\": %s in %s",
		port, other, other, filepath.Join(configDir, "config.json"))
}

func (a *app) urlCmd() *cobra.Command {
	var port int
	cmd := &cobra.Command{
		Use:   "url",
		Short: "Print the milli link (with the access token)",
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
			info, running := instance.Running(store.Dir())
			switch {
			case port != 0:
			case running && info.Port != 0:
				port = info.Port // the port it really runs on (maybe from --port)
			default:
				port = cfg.Port
			}
			token, err := store.Token()
			if err != nil {
				return err
			}
			fmt.Fprintln(cmd.OutOrStdout(), server.URL(port, token))
			if !running {
				fmt.Fprintln(cmd.ErrOrStderr(), "(milli isn't running: start it with `milli serve` or `milli service start`)")
			}
			return nil
		},
	}
	cmd.Flags().IntVar(&port, "port", 0, "port to put in the link (default: the running milli's, else config.json's)")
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
			fmt.Fprintf(cmd.OutOrStdout(), "New link: %s\n", server.URL(cfg.Port, token))
			return nil
		},
	})
	return cmd
}
