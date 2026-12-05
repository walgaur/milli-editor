package cli

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/url"
	"os"
	"runtime"
	"strconv"
	"time"

	"github.com/spf13/cobra"

	"milli/internal/api"
	"milli/internal/fonts"
	"milli/internal/git"
	"milli/internal/instance"
	"milli/internal/process"
	"milli/internal/runner"
	"milli/internal/server"
	"milli/internal/service"
	"milli/internal/settings"
	"milli/internal/sysinfo"
	"milli/internal/terminal"
	"milli/internal/testcases"
	"milli/internal/toolchain"
	"milli/internal/webui"
	"milli/internal/workspace"
)

const toolchainCacheTTL = 15 * time.Second

type serveOptions struct {
	port      int
	host      string
	publicURL string
	webDir    string
}

func (o *serveOptions) bind(cmd *cobra.Command) {
	cmd.Flags().IntVar(&o.port, "port", 0, "port to listen on (default from config.toml, else 7070)")
	cmd.Flags().StringVar(&o.host, "host", "",
		"address to listen on: 0.0.0.0 makes milli reachable from other machines (default from config.toml, else 127.0.0.1)")
	cmd.Flags().StringVar(&o.publicURL, "public-url", "",
		"address users open when milli is behind a domain or reverse proxy, e.g. https://milli.example.com (default from config.toml)")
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
		host := cmp.Or(opts.host, cfg.Host, server.DefaultHost)
		public, err := server.ParsePublicURL(cmp.Or(opts.publicURL, cfg.PublicURL))
		if err != nil {
			return err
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

		ln, err := server.Listen(host, port)
		switch {
		case errors.Is(err, server.ErrPortInUse):
			return portInUse(host, port)
		case errors.Is(err, server.ErrNotLocalAddress):
			return notLocalAddress(host)
		case err != nil:
			return err
		}
		defer ln.Close()
		info := instance.Info{Port: port, Host: host}
		if public != nil {
			info.PublicURL = public.String()
		}
		if err := lock.Record(info); err != nil {
			log.Warn("couldn't record the address in the lock file", "err", err)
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
			Host:      host,
			PublicURL: public,
			Token:     store.CurrentToken,
			Version:   a.version,
			OS:        runtime.GOOS,
			Languages: toolchain.NewCatalog(a.langs, detector, languageSettings(store)),
			Settings:  store,
			Runner:    run,
			System:    sysinfo.NewSampler(ws.Root),
			Runs:      sysinfo.NewRunsFeed(run),
			Terminals: terminal.NewManager(),
			Git: git.NewTracker(ws.Root, func() bool {
				st, err := store.Settings()
				return err == nil && st.Editor.GitChanges
			}, ws.Events, log),
			Workspace: ws,
			Fonts:     fonts.NewCatalog(),
			WebUI:     ui,
			Log:       log,
		})
		return srv.Serve(ctx, ln, func() {
			printStartup(host, port, public, token)
		})
	})
}

// printStartup prints the link(s) to open, and a warning when milli can be reached from
// other machines without HTTPS.
func printStartup(host string, port int, public *url.URL, token string) {
	links := server.Links(host, port, public, token)
	fmt.Printf("milli running at %s\n", links[0])
	for _, l := range links[1:] {
		fmt.Printf("             or %s\n", l)
	}
	if server.IsLocal(host) && public == nil {
		return
	}
	if net.ParseIP(host) != nil && net.ParseIP(host).IsUnspecified() && public == nil {
		fmt.Println("On a cloud server, use its public IP or domain in place of these addresses,")
		fmt.Printf("and allow port %d in its firewall.\n", port)
	}
	if public == nil || public.Scheme != "https" || !server.IsLocal(host) {
		fmt.Println()
		fmt.Println("Warning: milli can be reached from other machines over plain HTTP.")
		fmt.Println("Anyone with the link can run code as you, and the link can be read on the network.")
		fmt.Println("For anything beyond a quick test, put it behind HTTPS:")
		fmt.Println("https://github.com/walgaur/milli-editor/blob/mainline/docs/guide.md#remote-access")
	}
}

// address is where this user's milli listens and how to reach it: the running one's, else
// config.toml's.
type address struct {
	host    string
	port    int
	public  *url.URL
	running bool
}

func currentAddress(dir string, cfg settings.Config) address {
	a := address{host: cmp.Or(cfg.Host, server.DefaultHost), port: cfg.Port}
	a.public, _ = server.ParsePublicURL(cfg.PublicURL)
	if info, ok := instance.Running(dir); ok {
		a.running = true
		if info.Port != 0 { // the address it really runs at (maybe from flags)
			a.host, a.port = cmp.Or(info.Host, server.DefaultHost), info.Port
			a.public, _ = server.ParsePublicURL(info.PublicURL)
		}
	}
	return a
}

// alreadyRunning explains that this user's milli is running and how to reach or stop it.
func alreadyRunning(r *instance.RunningError, token string) error {
	where := "Run `milli url` for its link."
	if r.Info.Port != 0 {
		public, _ := server.ParsePublicURL(r.Info.PublicURL)
		where = "Its link: " + server.Links(r.Info.Host, r.Info.Port, public, token)[0]
	}
	return fmt.Errorf("%w\n%s\nTo start a new one, stop it first: Ctrl+C in its terminal, or `milli service stop`.",
		r, where)
}

// portInUse explains that another program has the port and how to choose another one.
func portInUse(host string, port int) error {
	other := "<port>"
	if p := server.FreePort(host, port); p != 0 {
		other = strconv.Itoa(p)
	}
	return fmt.Errorf("port %d is already in use by another program.\n"+
		"Start milli on another port:  milli serve --port %s\n"+
		"To always use that port:      milli config set port %s",
		port, other, other)
}

// notLocalAddress explains a --host that isn't an address of this machine.
func notLocalAddress(host string) error {
	return fmt.Errorf("can't listen on %s: it isn't an address of this machine.\n"+
		"To accept connections on every address (e.g. a cloud server's public IP), use --host 0.0.0.0", host)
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
			addr := currentAddress(store.Dir(), cfg)
			if port != 0 {
				addr.port = port
			}
			token, err := store.Token()
			if err != nil {
				return err
			}
			for _, l := range server.Links(addr.host, addr.port, addr.public, token) {
				fmt.Fprintln(cmd.OutOrStdout(), l)
			}
			if !addr.running {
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
			addr := currentAddress(store.Dir(), cfg)
			fmt.Fprintf(cmd.OutOrStdout(), "New link: %s\n", server.Links(addr.host, addr.port, addr.public, token)[0])
			return nil
		},
	})
	return cmd
}

// languagePaths reads the compiler/interpreter paths set in Settings → Languages.
func languageSettings(store *settings.Store) func() map[string]api.LanguageSettings {
	return func() map[string]api.LanguageSettings {
		st, err := store.Settings()
		if err != nil {
			return nil
		}
		return st.Languages
	}
}
