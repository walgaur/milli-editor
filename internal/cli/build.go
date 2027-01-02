package cli

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"time"

	"milli/internal/api"
	"milli/internal/auth"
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

// toolchainCacheTTL is how long a scan for compilers is trusted before looking again.
const toolchainCacheTTL = 15 * time.Second

// parts is a running Milli: the HTTP server and what to close once it has stopped.
type parts struct {
	server  *server.Server
	closers []func()
	// idle reports that no program is running, in a run or in a terminal's foreground (an
	// update waits for that to restart).
	idle func() bool
	// keepTemporary leaves the temporary files for the new version (restarting in place).
	keepTemporary func()
}

// close closes the parts, the last built first.
func (p *parts) close() {
	for _, c := range slices.Backward(p.closers) {
		c()
	}
}

// build makes every part of Milli and wires them together (see docs/architecture.md).
// On an error, what was built so far is still closed by parts.close.
func (a *app) build(store *settings.Store, at instance.Address, webDir string, log *slog.Logger, recent *recentLog) (*parts, error) {
	p := &parts{}

	detector := toolchain.NewDetector(toolchainCacheTTL)
	proc := process.NewRunner(process.Options{Cgroups: true, Log: log})
	run, err := runner.New(runner.Config{
		Languages:  a.langs,
		Detector:   detector,
		Settings:   store,
		Process:    proc,
		BuildCache: buildCacheDir(),
	})
	if err != nil {
		return p, err
	}

	watcher, err := workspace.NewWatcher(log)
	if err != nil {
		return p, err
	}
	p.closers = append(p.closers, func() { _ = watcher.Close() })
	ws := workspace.NewService(store, watcher)
	kept := false
	p.keepTemporary = func() { kept = true; ws.KeepTemporary() }
	ws.SetCleaner(func(base string) {
		if err := startCleaner(base); err != nil {
			log.Warn("after a crash, the temporary files will stay until the next start", "err", err)
		}
	})
	if cases, err := testcases.OpenDefault(); err == nil {
		// A folder keeps its files' test cases in itself (.milli/tests); the temporary
		// files keep theirs in Milli's data folder.
		ws.SetTestCases(func(root string, temporary bool) workspace.CaseStore {
			if temporary {
				return cases
			}
			return cases.InFolder(root)
		})
	} else {
		log.Warn("test cases won't be kept", "err", err)
	}
	if err := openWorkspace(ws, store, log); err != nil {
		return p, err
	}
	// Temporary files exist only while Milli runs.
	p.closers = append(p.closers, func() {
		n, err := ws.Close()
		switch {
		case err != nil:
			log.Warn("couldn't delete the temporary files", "err", err)
		case n > 0:
			fmt.Printf("milli stopped: deleted %d temporary file(s)\n", n)
		}
		if !kept && err == nil {
			forgetTemporary(log)
		}
	})

	ui, err := webui.New(webDir)
	if err != nil {
		return p, err
	}

	tracker := git.NewTracker(ws.Root, func() bool {
		st, err := store.Settings()
		return err == nil && st.Editor.GitChanges
	}, ws.Events, log)
	p.closers = append(p.closers, tracker.Close)

	sessions, err := auth.NewSessions(store, signOutAfter(store), log)
	if err != nil {
		return p, err
	}
	ctx, stop := context.WithCancel(context.Background())
	go sessions.Run(ctx)
	p.closers = append(p.closers, func() { stop(); sessions.Close() })

	terminals := terminal.NewManager(log)
	languages := toolchain.NewCatalog(a.langs, detector, languageSettings(store))
	diag := diagnostics{
		about:     a.about,
		inService: service.InService(),
		cgroups:   proc.UsesCgroups,
		languages: languages.List,
		problem: func() string {
			st, err := store.Settings()
			if err != nil {
				return err.Error()
			}
			return st.Problem
		},
		recent: recent,
	}
	p.server = server.New(server.Config{
		PublicURL:   at.Public,
		Token:       store.CurrentToken,
		Auth:        sessions,
		Languages:   languages,
		Settings:    store,
		Runner:      run,
		System:      sysinfo.NewSampler(ws.Root, ws.Events),
		Runs:        run.Feed(),
		Terminals:   terminals,
		Git:         tracker,
		Workspace:   ws,
		Fonts:       fonts.NewCatalog(),
		WebUI:       ui,
		Log:         log,
		About:       a.about,
		Diagnostics: diag.text,
	})
	// A build or `dnf upgrade` running in a terminal would end with Milli: wait for it too.
	p.idle = func() bool { return run.Running() == 0 && terminals.Busy() == 0 }
	return p, nil
}

// openWorkspace opens the last folder or temporary files, and clears away what a crashed
// Milli left of its own.
func openWorkspace(ws *workspace.Service, store *settings.Store, log *slog.Logger) error {
	kept := workspace.KeptTemporary()
	if err := ws.Init(); err != nil { // deletes the crashed one's folder
		return fmt.Errorf("open workspace: %w", err)
	}
	if !kept {
		forgetTemporary(log)
		if err := store.ForgetLanguages(workspace.TemporaryGone); err != nil {
			log.Warn("couldn't delete the languages picked for temporary files", "err", err)
		}
	}
	return nil
}

// signOutAfter reads how long a session may go unused (Settings → General, with a password).
func signOutAfter(store *settings.Store) func() time.Duration {
	return func() time.Duration {
		minutes := settings.DefaultSignOutAfter
		if st, err := store.Settings(); err == nil {
			minutes = st.Access.SignOutAfter
		}
		return time.Duration(minutes) * time.Minute
	}
}

// languageSettings reads the compiler and interpreter choices made in Settings → Languages.
func languageSettings(store *settings.Store) func() map[string]api.LanguageSettings {
	return func() map[string]api.LanguageSettings {
		st, err := store.Settings()
		if err != nil {
			return nil
		}
		return st.Languages
	}
}

// buildCacheDir is where the last builds are kept: ~/.cache/milli/builds (or
// $XDG_CACHE_HOME/milli/builds); "" (none kept) if there's no cache folder.
func buildCacheDir() string {
	base, err := os.UserCacheDir()
	if err != nil {
		return ""
	}
	return filepath.Join(base, "milli", "builds")
}
