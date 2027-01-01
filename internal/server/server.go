// Package server is Milli's HTTP server: the API under /api/v1 that the page uses, and the
// page itself. Handlers are thin: they decode a request, call one of the services in
// Config, and answer; the work happens in the other packages.
//
// Files:
//   - server.go: Config (the services), New, Serve and shutdown.
//   - routes.go: every route, in one list; middleware.go: Host and Origin checks, the
//     session (the tray's token), security headers, "only the page with the editor changes
//     things"; handlers_session.go: signing in.
//   - respond.go: JSON in and out, body limits; errors.go: error → HTTP status table.
//   - pages.go: each page's event queue (GET /events); editor.go: which page has the
//     editor (Milli is open in one place at a time); sse.go: Server-Sent Events.
//   - handlers_*.go: the handlers, by area.
package server

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"time"

	"milli/internal/api"
	"milli/internal/auth"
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
		// Stdin and SetStdin keep each open file's STDIN text, per folder.
		Stdin(folder string) map[string]string
		SetStdin(api.SaveStdin) error
	}
	// RunService executes code.
	RunService interface {
		// Start admits and registers a run, runs it in the background (until ctx ends)
		// and returns its id; emit gets its events.
		Start(ctx context.Context, req runner.Request, emit func(api.RunEvent)) (string, error)
		WriteStdin(id, data string, eof bool) error
		StopRun(id string) error
		// StopClient stops every run of a browser tab that has gone.
		StopClient(client string)
		// Wait waits for the runs to end (after their context was cancelled), or for ctx.
		Wait(ctx context.Context)
	}
	// RunsService lists the runs in progress from every browser tab.
	RunsService interface {
		Snapshot() api.RunList
		Subscribe() (<-chan api.RunList, func())
	}
	// SystemService samples this machine's CPU, memory and disk use.
	SystemService interface {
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
		SaveTestCases(in api.TestCases) (string, error)
		DeleteTestCases(rel string) error
		OrphanTestCases() api.OrphanCases
		AttachTestCases(in api.AttachTestCases) error
		Board() (api.Board, error)
		SaveBoard(in api.SaveBoard) (api.BoardVersion, error)
		Events() (<-chan api.FSEvent, func())
	}
)

// Config configures the server.
type Config struct {
	// PublicURL is the address users open when milli sits behind a domain or a reverse
	// proxy (e.g. https://milli.example.com); nil when there is none.
	PublicURL *url.URL
	// Token returns the tray's access token (re-read when the file changes).
	Token func() string
	// Auth is the sign-in: every browser signs in (with the password, or without one when
	// Milli was set up so). Required.
	Auth *auth.Sessions
	// PeerUID says which user opened a connection from this machine (remote and local are
	// its two ends), for onlyMe; nil reads /proc (address.PeerUID).
	PeerUID   func(remote, local string) (int, error)
	Languages LanguageService
	Settings  SettingsService
	Runner    RunService
	Workspace WorkspaceService
	Fonts     FontService
	// Terminals runs the built-in terminal (nil: no terminals).
	Terminals *terminal.Manager
	// Git tells which files changed since the last commit (nil: never any).
	Git    *git.Tracker
	System SystemService // nil: no system usage on the event stream
	Runs   RunsService   // nil: /runs answers 404
	WebUI  http.Handler
	Log    *slog.Logger
	// About is what GET /about answers: the version, how it was built, who made it.
	About api.About
	// Diagnostics is what GET /diagnostics answers (Copy diagnostics); nil: little.
	Diagnostics func(ctx context.Context) string
}

// Server is milli's HTTP server.
type Server struct {
	cfg     Config
	handler http.Handler
	// runCtx is the context of runs started with POST /run/start (they outlive their
	// request); cancelled when the server stops, which kills them.
	runCtx  context.Context
	stopAll context.CancelFunc
	pages   *pageHub // the pages open, and which one has the editor
}

// New builds the server and its routes.
func New(cfg Config) *Server {
	s := &Server{cfg: cfg}
	s.runCtx, s.stopAll = context.WithCancel(context.Background())
	s.handler = s.routes()
	return s
}

// Serve serves on lns (from address.Listen) until ctx is cancelled, then shuts down
// gracefully.
func (s *Server) Serve(ctx context.Context, lns []net.Listener, ready func()) error {
	srv := &http.Server{
		Handler:           s.handler,
		ReadHeaderTimeout: 10 * time.Second,
		// A connection idle between requests is closed; bodies have their own limit
		// (bodyReadTimeout). No read or write timeout for the whole request: terminals and
		// the event stream stay open for hours.
		IdleTimeout: 2 * time.Minute,
		BaseContext: func(net.Listener) context.Context { return ctx },
		ConnContext: func(ctx context.Context, c net.Conn) context.Context {
			dropSilent(c)
			return withPeerInfo(ctx) // where it came from, and who opened it (onlyMe)
		},
		ErrorLog: slog.NewLogLogger(s.cfg.Log.Handler(), slog.LevelWarn),
	}
	errCh := make(chan error, len(lns))
	for _, ln := range lns {
		go func() { errCh <- srv.Serve(ln) }()
	}
	if ready != nil {
		ready()
	}
	// However serving ends, nothing outlives the server: runs and terminals are stopped
	// last, once (the HTTP server first stops taking requests, so none starts meanwhile).
	defer s.stopRunsAndTerminals()
	select {
	case err := <-errCh:
		return fmt.Errorf("serve: %w", err)
	case <-ctx.Done():
	}
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	err := srv.Shutdown(shutdownCtx)
	// Every srv.Serve has returned, so the listeners are closed, before the runs are stopped:
	// when Shutdown came before those goroutines had started, they would still be open.
	for range lns {
		<-errCh
	}
	if err != nil && !errors.Is(err, context.DeadlineExceeded) {
		return fmt.Errorf("shutdown: %w", err)
	}
	return nil
}

// stopRunsAndTerminals stops every run and terminal, waiting (a little) for the runs to be
// gone, so nothing outlives the server and run folders are removed before Milli exits.
func (s *Server) stopRunsAndTerminals() {
	s.stopAll() // cancels every run's context
	if s.cfg.Terminals != nil {
		s.cfg.Terminals.Shutdown()
	}
	if s.cfg.Runner != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		s.cfg.Runner.Wait(ctx)
	}
}
