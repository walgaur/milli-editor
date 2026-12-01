package cli

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"runtime"
	"time"

	"github.com/spf13/cobra"

	"milli/internal/fonts"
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
		return srv.ListenAndServe(ctx, func() {
			fmt.Printf("milli running at %s\n", server.URL(port, token))
		})
	})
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
			if port == 0 {
				port = cfg.Port
			}
			token, err := store.Token()
			if err != nil {
				return err
			}
			fmt.Fprintln(cmd.OutOrStdout(), server.URL(port, token))
			return nil
		},
	}
	cmd.Flags().IntVar(&port, "port", 0, "port to put in the link (default from config.json)")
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
