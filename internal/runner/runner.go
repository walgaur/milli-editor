// Package runner runs the user's code: it picks the language and its compiler or
// interpreter, puts the file alone in a fresh folder, compiles it, runs it under the memory
// and output limits (once, or once per test case), and reports output and results as they
// happen.
//
// A page starts a run with Start: it is admitted (one at a time per browser tab, and a
// few in total), registered so it can be stopped and fed console input, and then runs in the
// background, sending its events (runs.go). Run is the same pipeline without the
// bookkeeping (steps.go). Feed reports the runs in progress with their resource use
// (feed.go).
package runner

import (
	"context"
	"fmt"
	"io"
	"os"
	"sync"

	"milli/internal/api"
	"milli/internal/language"
	"milli/internal/process"
	"milli/internal/toolchain"
)

const mb = 1 << 20

// Request is one run.
type Request struct {
	FileName string
	Language string // "" = detect from the file extension
	Content  string
	Stdin    string
	// Interactive keeps stdin open after Stdin: StdinStream supplies the rest of the input
	// (Start sets it up), and the language's interactive helper (unbuffered output) is
	// compiled in.
	Interactive bool
	StdinStream io.Reader
	// Cases runs the compiled program once per input instead of once with Stdin.
	Cases []string
	// Rebuild compiles even when a build of the same code is kept (see buildcache.go).
	Rebuild bool
	// Shown in the list of running programs.
	Path   string // workspace-relative path of the file
	Folder string // the open folder
	Client string // the browser tab that started the run

	id string // set by Start; ties the run's processes to it
}

// SettingsProvider returns the current settings (read at the start of each run).
type SettingsProvider interface {
	Settings() (api.Settings, error)
}

// Config holds the Runner's dependencies.
type Config struct {
	Languages *language.Registry
	Detector  *toolchain.Detector
	Settings  SettingsProvider
	Process   *process.Runner
	TempRoot  string // "" = a private per-user folder in the OS temp folder (runsRoot)
	// BuildCache is where the last builds are kept (buildcache.go); "" keeps none.
	BuildCache string
}

// Runner runs requests. It is safe for concurrent use.
type Runner struct {
	langs    *language.Registry
	detector *toolchain.Detector
	settings SettingsProvider
	proc     *process.Runner
	root     runsFolder
	builds   *buildCache

	runs runTable       // runs started with Start
	bg   sync.WaitGroup // their goroutines
	feed *Feed
}

// New creates a Runner and empties its folder for runs.
func New(cfg Config) (*Runner, error) {
	r := &Runner{
		langs:    cfg.Languages,
		detector: cfg.Detector,
		settings: cfg.Settings,
		proc:     cfg.Process,
		builds:   &buildCache{dir: cfg.BuildCache},
	}
	if cfg.TempRoot == "" {
		if err := r.root.open(); err != nil {
			return nil, err
		}
	} else {
		if err := os.RemoveAll(cfg.TempRoot); err != nil {
			return nil, fmt.Errorf("clean temp run dir: %w", err)
		}
		if err := os.MkdirAll(cfg.TempRoot, 0o700); err != nil {
			return nil, fmt.Errorf("create temp run dir: %w", err)
		}
		r.root.dir = cfg.TempRoot
	}
	r.feed = newFeed(r)
	return r, nil
}

// Feed reports the runs in progress (see Feed).
func (r *Runner) Feed() *Feed { return r.feed }

// Running is how many runs are in progress, now.
func (r *Runner) Running() int { return len(r.runs.snapshot()) }

// Run runs a request, telling obs about output as it is produced, and returns the result
// (without its output: obs had it). Cancelling ctx kills the program and every process it
// started; the status is then "stopped".
func (r *Runner) Run(ctx context.Context, req Request, obs Observer) api.RunResult {
	if err := validateFileName(req.FileName); err != nil {
		return failure(api.StatusInvalidRequest, err.Error())
	}
	if err := validateInput(req); err != nil {
		return failure(api.StatusInvalidRequest, err.Error())
	}
	def, err := r.resolveLanguage(req)
	if err != nil {
		return failure(api.StatusInvalidRequest, err.Error())
	}
	st, err := r.settings.Settings()
	if err != nil {
		return failure(api.StatusInternalError, fmt.Sprintf("load settings: %v", err))
	}
	tool := r.detector.Resolve(ctx, def, st.Languages[def.ID])
	if ctx.Err() != nil { // stopped while the compiler was being looked for
		return failure(api.StatusStopped, "")
	}
	if !tool.Available {
		return failure(api.StatusToolchainMissing, toolchain.MissingMessage(def, tool))
	}
	flags, err := language.ParseFlags(st.Languages[def.ID].Flags)
	if err != nil {
		return failure(api.StatusInvalidRequest, fmt.Sprintf("%s flags: %v", def.Name, err))
	}

	dir, err := r.root.newRun()
	if err != nil {
		return failure(api.StatusInternalError, fmt.Sprintf("create run dir: %v", err))
	}
	defer func() { _ = removeFolder(dir) }()

	env := programEnv(environ(), def.Env)
	plan := def.Plan(req.FileName, req.Content, flags, env)
	// Output shows the file's name, not where the run put it.
	strip := newPathStripper(dir, plan.FileName, req.FileName)
	res := r.execute(ctx, execution{
		def:   def,
		plan:  plan,
		env:   env,
		strip: strip,
		tool:  tool.Command,
		flags: flags,
		dir:   dir,
		req:   req,
		obs:   &strippingObserver{next: obs, strip: strip},
		lim:   st.Limits,
	})
	res.Message = strip.string(res.Message)
	return res
}

func failure(status api.RunStatus, msg string) api.RunResult {
	return api.RunResult{Status: status, Message: msg}
}

func ptr[T any](v T) *T { return &v }
