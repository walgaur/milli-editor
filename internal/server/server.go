// Package server implements milli's HTTP server: routing, middleware (host/origin
// checks, token-cookie auth), consistent errors and thin API handlers.
package server

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"syscall"
	"time"

	"milli/internal/api"
	"milli/internal/git"
	"milli/internal/runner"
	"milli/internal/terminal"
)

// Services the handlers depend on. Handlers only decode, call these, and encode.
type (
	// LanguageService lists languages with toolchain availability.
	LanguageService interface {
		List(ctx context.Context) []api.Language
		Refresh()
	}
	// SettingsService reads and writes settings and UI state.
	SettingsService interface {
		Settings() (api.Settings, error)
		SaveSettings(api.Settings) (api.Settings, error)
		State() (api.State, error)
		PatchState(api.StatePatch) (api.State, error)
	}
	// RunService executes code.
	RunService interface {
		RunBuffered(ctx context.Context, req runner.Request) api.RunResult
		RunStream(ctx context.Context, req runner.Request, emit func(api.RunEvent))
		WriteStdin(id, data string, eof bool) error
		// Admit reserves a run slot for a browser tab (7 per tab, 20 in total).
		Admit(client string) (release func(), err error)
		StopRun(id string) error
		// StopClient stops every run of a browser tab that has gone.
		StopClient(client string)
	}
	// RunsService lists the runs in progress from every browser tab.
	RunsService interface {
		Snapshot() api.RunList
		Subscribe() (<-chan api.RunList, func())
	}
	// SystemService samples this machine's CPU, memory and disk use.
	SystemService interface {
		Snapshot() api.SystemStats
		Subscribe() (<-chan api.SystemStats, func())
	}
	// FontService lists the fonts installed on this machine.
	FontService interface {
		List(refresh bool) []api.Font
	}
	// WorkspaceService manages the open folder and its files.
	WorkspaceService interface {
		Info() api.Workspace
		Root() string
		Open(path string) error
		UseTemporary() error
		MoveTemporary(path string, overwrite bool) error
		Reveal(rel string) error
		Browse(path string) (api.BrowseResult, error)
		MakeFolder(parent, name string) (string, error)
		Tree(rel string) (api.TreeResult, error)
		ListFiles() (api.FileList, error)
		Read(rel string) (api.FileContent, error)
		Save(req api.SaveFileRequest) (api.FileVersion, error)
		CreateFile(rel string) (api.FileVersion, error)
		CreateDir(rel string) error
		Rename(from, to string) error
		Duplicate(rel string) (string, error)
		Delete(rel string) error
		TestCases(rel string) (api.TestCases, error)
		SaveTestCases(in api.TestCases) error
		Events() (<-chan api.FSEvent, func())
	}
)

// Config configures the server.
type Config struct {
	Port int
	// Host is where milli listens ("" = DefaultHost). Anything but a loopback address
	// makes milli reachable from other machines, which relaxes the Host header check.
	Host string
	// PublicURL is the address users open when milli sits behind a domain or a reverse
	// proxy (e.g. https://milli.example.com); nil when there is none.
	PublicURL *url.URL
	// Token returns the current access token (re-read so regeneration applies live).
	Token     func() string
	Version   string
	OS        string
	Languages LanguageService
	Settings  SettingsService
	Runner    RunService
	Workspace WorkspaceService
	Fonts     FontService
	// Terminals runs the built-in terminal (nil: no terminals).
	Terminals *terminal.Manager
	// Git tells which files changed since the last commit (nil: never any).
	Git    *git.Tracker
	System SystemService // nil: /system answers 404
	Runs   RunsService   // nil: /runs answers 404
	WebUI  http.Handler
	Log    *slog.Logger
}

// Server is milli's HTTP server.
type Server struct {
	cfg     Config
	handler http.Handler
	// runCtx is the context of runs started with POST /run/start (they outlive their
	// request); cancelled when the server stops, which kills them.
	runCtx  context.Context
	stopAll context.CancelFunc
}

// New builds the server and its routes.
func New(cfg Config) *Server {
	s := &Server{cfg: cfg}
	s.runCtx, s.stopAll = context.WithCancel(context.Background())
	s.handler = s.routes()
	return s
}

// Handler returns the root HTTP handler (useful for tests).
func (s *Server) Handler() http.Handler { return s.handler }

// URL is the link users open, including the token.
func URL(port int, token string) string {
	return fmt.Sprintf("http://localhost:%d/?token=%s", port, token)
}

// ErrPortInUse is returned by Listen when another program already listens on the port.
var ErrPortInUse = errors.New("port already in use")

// Listen opens host:port ("" host = DefaultHost, this machine only).
func Listen(host string, port int) (net.Listener, error) {
	if host == "" {
		host = DefaultHost
	}
	addr := net.JoinHostPort(strings.Trim(host, "[]"), strconv.Itoa(port))
	ln, err := net.Listen("tcp", addr)
	switch {
	case errors.Is(err, syscall.EADDRINUSE):
		return nil, fmt.Errorf("listen on %s: %w", addr, ErrPortInUse)
	case errors.Is(err, syscall.EADDRNOTAVAIL):
		return nil, fmt.Errorf("listen on %s: %w", addr, ErrNotLocalAddress)
	case err != nil:
		return nil, fmt.Errorf("listen on %s: %w", addr, err)
	}
	return ln, nil
}

// FreePort returns the first port after port that is free on host, or 0 if none of the
// next few are.
func FreePort(host string, port int) int {
	for p := port + 1; p <= min(port+50, 65535); p++ {
		if ln, err := Listen(host, p); err == nil {
			ln.Close()
			return p
		}
	}
	return 0
}

// Serve serves on ln (from Listen) until ctx is cancelled, then shuts down gracefully.
func (s *Server) Serve(ctx context.Context, ln net.Listener, ready func()) error {
	srv := &http.Server{
		Handler:           s.handler,
		ReadHeaderTimeout: 10 * time.Second,
		BaseContext:       func(net.Listener) context.Context { return ctx },
		ErrorLog:          slog.NewLogLogger(s.cfg.Log.Handler(), slog.LevelWarn),
	}
	errCh := make(chan error, 1)
	go func() { errCh <- srv.Serve(ln) }()
	if ready != nil {
		ready()
	}
	select {
	case err := <-errCh:
		return fmt.Errorf("serve: %w", err)
	case <-ctx.Done():
	}
	s.stopAll() // runs started with POST /run/start
	if s.cfg.Terminals != nil {
		s.cfg.Terminals.Shutdown()
	}
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil && !errors.Is(err, context.DeadlineExceeded) {
		return fmt.Errorf("shutdown: %w", err)
	}
	return nil
}

func (s *Server) routes() http.Handler {
	apiMux := http.NewServeMux()
	h := &handlers{cfg: s.cfg, runCtx: s.runCtx}
	h.pages = newPageHub(pageGrace, func(client string) {
		if s.cfg.Runner != nil {
			s.cfg.Runner.StopClient(client) // its page was closed or reloaded
		}
		if s.cfg.Terminals != nil {
			s.cfg.Terminals.Detach(client) // terminals keep running for the next page
		}
	})
	const p = "/api/v1"
	apiMux.HandleFunc("GET "+p+"/info", h.info)
	apiMux.HandleFunc("GET "+p+"/languages", h.languages)
	apiMux.HandleFunc("GET "+p+"/fonts", h.fonts)
	apiMux.HandleFunc("GET "+p+"/settings", h.getSettings)
	apiMux.HandleFunc("PUT "+p+"/settings", h.putSettings)
	apiMux.HandleFunc("GET "+p+"/state", h.getState)
	apiMux.HandleFunc("PATCH "+p+"/state", h.patchState)
	apiMux.HandleFunc("POST "+p+"/run", h.run)
	apiMux.HandleFunc("POST "+p+"/run/stream", h.runStream)
	apiMux.HandleFunc("POST "+p+"/run/{id}/stdin", h.runStdin)
	apiMux.HandleFunc("POST "+p+"/run/start", h.runStart)
	apiMux.HandleFunc("POST "+p+"/run/{id}/stop", h.runStop)
	apiMux.HandleFunc("GET "+p+"/events", h.pageEvents)
	apiMux.HandleFunc("POST "+p+"/pages/{client}/close", h.pageClose)
	apiMux.HandleFunc("POST "+p+"/pages/{client}/claim", h.pageClaim)
	apiMux.HandleFunc("POST "+p+"/pages/{client}/handoff", h.pageHandoff)
	apiMux.HandleFunc("POST "+p+"/pages/{client}/handoffs", h.pageHandoffs)
	apiMux.HandleFunc("GET "+p+"/runs", h.runs)
	apiMux.HandleFunc("GET "+p+"/runs/events", h.runsEvents)
	apiMux.HandleFunc("GET "+p+"/workspace", h.getWorkspace)
	apiMux.HandleFunc("PUT "+p+"/workspace", h.putWorkspace)
	apiMux.HandleFunc("POST "+p+"/workspace/move", h.moveWorkspace)
	apiMux.HandleFunc("GET "+p+"/browse", h.browse)
	apiMux.HandleFunc("POST "+p+"/browse/folder", h.makeFolder)
	apiMux.HandleFunc("GET "+p+"/fs/tree", h.tree)
	apiMux.HandleFunc("GET "+p+"/fs/files", h.listFiles)
	apiMux.HandleFunc("GET "+p+"/fs/file", h.readFile)
	apiMux.HandleFunc("PUT "+p+"/fs/file", h.saveFile)
	apiMux.HandleFunc("POST "+p+"/fs/file", h.createFile)
	apiMux.HandleFunc("POST "+p+"/fs/dir", h.createDir)
	apiMux.HandleFunc("POST "+p+"/fs/rename", h.rename)
	apiMux.HandleFunc("POST "+p+"/fs/duplicate", h.duplicate)
	apiMux.HandleFunc("DELETE "+p+"/fs/entry", h.deleteEntry)
	apiMux.HandleFunc("POST "+p+"/fs/reveal", h.reveal)
	apiMux.HandleFunc("GET "+p+"/system", h.system)
	apiMux.HandleFunc("GET "+p+"/system/events", h.systemEvents)
	apiMux.HandleFunc("GET "+p+"/cases", h.getCases)
	apiMux.HandleFunc("PUT "+p+"/cases", h.putCases)
	apiMux.HandleFunc("GET "+p+"/fs/events", h.events)
	apiMux.HandleFunc("GET "+p+"/git/status", h.gitStatus)
	apiMux.HandleFunc("GET "+p+"/git/original", h.gitOriginal)
	apiMux.HandleFunc("GET "+p+"/terminals", h.terminals)
	apiMux.HandleFunc("POST "+p+"/terminals", h.newTerminal)
	apiMux.HandleFunc("DELETE "+p+"/terminals/{id}", h.closeTerminal)
	apiMux.HandleFunc("GET "+p+"/terminals/{id}/connect", h.connectTerminal)
	apiMux.HandleFunc("/api/", func(w http.ResponseWriter, _ *http.Request) {
		writeError(w, http.StatusNotFound, api.CodeNotFound, "no such endpoint")
	})

	mux := http.NewServeMux()
	mux.Handle("/api/", s.requireAuth(h.requireEditor(apiMux)))
	mux.Handle("/", s.tokenLogin(s.cfg.WebUI))

	return s.checkHost(s.checkOrigin(mux))
}
