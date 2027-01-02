package runner

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"

	"milli/internal/api"
	"milli/internal/language"
	"milli/internal/process"
)

// The steps of a run: write the source, compile it, run it (once or per test case).

const (
	// compileOutputMax caps what is kept of a compiler's output (the rest is dropped, with
	// a note saying so; the compiler isn't stopped).
	compileOutputMax = 1 << 20
	// compileMemoryMax stops a compiler that runs away (a template explosion can eat all
	// the memory there is). Not the run's own limit: a judge-like 256 MB would be too little
	// for compiling, say, bits/stdc++.h.
	compileMemoryMax = 2 << 30
	// compileTimeMax stops a compiler that never finishes (the run's own time limit is for
	// the program).
	compileTimeMax = 60 * time.Second
)

// execution is one run's resolved inputs.
type execution struct {
	def   language.Definition
	plan  language.Plan // how this source is built and run
	env   []string
	strip *pathStripper
	tool  []string // the compiler or interpreter
	flags []string
	dir   string // the run's folder
	req   Request
	obs   Observer
	lim   api.LimitSettings
}

// writeSource writes exactly one file into the run's folder, the active tab's content under
// its own name (or the one its language needs), so nothing else from the user's folder is visible to the compiler or the
// program. It returns the file's path.
func writeSource(dir, name, content string) (string, error) {
	src := filepath.Join(dir, name)
	if err := os.WriteFile(src, []byte(content), 0o600); err != nil {
		return "", fmt.Errorf("write source file: %w", err)
	}
	return src, nil
}

func (r *Runner) execute(ctx context.Context, x execution) api.RunResult {
	src, err := writeSource(x.dir, x.plan.FileName, x.req.Content)
	if err != nil {
		return failure(api.StatusInternalError, err.Error())
	}
	vars := language.Vars{Tool: x.tool, ToolDir: toolDir(x.tool), Flags: x.flags, Src: src, Out: outputPath(x.dir, x.plan.FileName), Entry: x.plan.Entry}
	if x.def.Memory != nil {
		vars.Memory = x.def.Memory(x.lim.MemoryLimitMB, x.flags, x.env)
	}
	if x.def.Helper != nil {
		if vars.Helper, err = writeHelper(x.dir, x.def.Helper, x.req.Interactive); err != nil {
			return failure(api.StatusInternalError, err.Error())
		}
	}

	var res api.RunResult
	if len(x.plan.Build) > 0 {
		x.obs.Phase(api.PhaseCompiling)
		ok, compileRes := r.build(ctx, x, vars)
		res = compileRes
		if !ok {
			return res
		}
	}

	args, err := language.Expand(x.plan.Run, vars)
	if err != nil {
		return failure(api.StatusInternalError, fmt.Sprintf("run command: %v", err))
	}
	x.obs.Phase(api.PhaseRunning)
	if len(x.req.Cases) > 0 {
		return r.runCases(ctx, x, args, res)
	}

	var stdin io.Reader = strings.NewReader(x.req.Stdin)
	if x.req.Interactive && x.req.StdinStream != nil {
		stdin = io.MultiReader(stdin, x.req.StdinStream)
	}
	run := r.runProgram(ctx, x, args, stdin)
	run.CompileTimeMs, run.BuildReused = res.CompileTimeMs, res.BuildReused
	return run
}

// toolDir is the folder a compiler or interpreter really is in (links followed), where the
// programs that come with it are.
func toolDir(tool []string) string {
	if len(tool) == 0 {
		return ""
	}
	path, err := exec.LookPath(tool[0])
	if err != nil {
		return ""
	}
	if path, err = filepath.EvalSymlinks(path); err != nil {
		return ""
	}
	return filepath.Dir(path)
}

// build runs the build's steps, in order. ok is false when the run must stop; res then
// holds the final result, otherwise it carries the time the build took. The limits are for
// all the steps together.
func (r *Runner) build(ctx context.Context, x execution, vars language.Vars) (ok bool, res api.RunResult) {
	steps := make([][]string, len(x.plan.Build))
	for i, template := range x.plan.Build {
		args, err := language.Expand(template, vars)
		if err != nil {
			return false, failure(api.StatusInternalError, fmt.Sprintf("compile command: %v", err))
		}
		steps[i] = args
	}
	// The same code built before (▶ on one case, Run after editing an input): use that build.
	key := r.builds.key(x, steps)
	if key != "" && x.req.Rebuild {
		r.builds.drop(key) // also when this build fails: the old one must not run after it
	} else if key != "" {
		if log, ok := r.builds.get(key, vars.Out); ok {
			if len(log) > 0 {
				x.obs.Output(StreamCompile, log)
			}
			return true, api.RunResult{BuildReused: true}
		}
	}
	out := newBudget(compileOutputMax, nil)
	var log logCapture
	cw := io.MultiWriter(out.writer(x.obs, StreamCompile), &log)
	buildCtx, timedOut, stopTimer := timeLimit(ctx, compileTimeMax)
	defer stopTimer()
	var took time.Duration
	for _, args := range steps {
		pr, err := r.buildStep(buildCtx, x, args, cw)
		if err != nil {
			return false, failure(api.StatusInternalError, fmt.Sprintf("start compiler: %v", err))
		}
		took += pr.Duration
		if res = buildResult(pr, timedOut.Load()); res.Status != "" {
			break
		}
	}
	res.CompileTimeMs = ptr(took.Milliseconds())
	if out.Exceeded() {
		x.obs.Output(StreamCompile, []byte(fmt.Sprintf("\n… (the compiler's output was cut off after %d MB)\n", compileOutputMax/mb)))
	}
	if res.Status != "" {
		return false, res
	}
	if key != "" {
		r.builds.put(key, vars.Out, x.strip.bytes(log.buf.Bytes())) // the next run has another folder
	}
	return true, res
}

func (r *Runner) buildStep(ctx context.Context, x execution, args []string, out io.Writer) (process.Result, error) {
	watch, done := r.track(x.req.id, api.PhaseCompiling, compileMemoryMax)
	defer done()
	return r.proc.Run(ctx, process.Spec{
		Args:             args,
		Dir:              x.dir,
		Env:              x.env,
		Stdout:           out,
		Stderr:           out,
		MemoryLimitBytes: compileMemoryMax,
		Watch:            watch,
	})
}

// buildResult is the run's result after a build step that ends it; its Status is "" when
// the step went well.
func buildResult(pr process.Result, timedOut bool) (res api.RunResult) {
	switch {
	case pr.Killed && timedOut:
		res.Status = api.StatusTimeLimitExceeded
		res.Message = fmt.Sprintf("The compiler ran for more than %d seconds and was stopped.", int(compileTimeMax.Seconds()))
	case pr.Killed:
		res.Status, res.Message = api.StatusStopped, "Stopped during compilation."
	case pr.MemoryExceeded:
		res.Status = api.StatusMemoryLimitExceeded
		res.Message = fmt.Sprintf("The compiler used more than %d GB of memory and was stopped.", compileMemoryMax>>30)
	case pr.ExitCode != 0:
		res.Status, res.ExitCode = api.StatusCompileError, ptr(pr.ExitCode)
	}
	return res
}

// runCases runs the compiled program once per test case, in order, each in a folder of its
// own (one alone has the run's). A failing case doesn't
// stop the others; stopping the run does. The returned result carries the compile time and
// the overall status: success once every case ran, stopped if the run was stopped.
func (r *Runner) runCases(ctx context.Context, x execution, args []string, res api.RunResult) api.RunResult {
	res.Status = api.StatusSuccess
	var folders *caseFolders
	if len(x.req.Cases) > 1 {
		var err error
		if folders, err = newCaseFolders(x.dir); err != nil {
			return failure(api.StatusInternalError, fmt.Sprintf("test case folder: %v", err))
		}
		defer folders.remove()
	}
	for i, input := range x.req.Cases {
		if ctx.Err() != nil {
			res.Status = api.StatusStopped
			return res
		}
		if folders != nil {
			if err := folders.next(); err != nil {
				return failure(api.StatusInternalError, fmt.Sprintf("test case folder: %v", err))
			}
		}
		x.obs.CaseStart(i)
		cr := r.runProgram(ctx, x, args, strings.NewReader(input))
		x.obs.CaseResult(i, cr)
		if cr.Status == api.StatusStopped {
			res.Status = api.StatusStopped
			return res
		}
	}
	return res
}

// runProgram runs the program once under the run's limits.
func (r *Runner) runProgram(ctx context.Context, x execution, args []string, stdin io.Reader) api.RunResult {
	// The time limit, but not in the console: there the program may be waiting for you.
	limitTime := time.Duration(0)
	if !x.req.Interactive {
		limitTime = time.Duration(x.lim.TimeLimitSec) * time.Second
	}
	timedCtx, timedOut, stopTimer := timeLimit(ctx, limitTime)
	defer stopTimer()
	runCtx, cancel := context.WithCancel(timedCtx)
	defer cancel()
	out := newBudget(int64(x.lim.OutputLimitMB)*mb, cancel) // too much output stops it

	var res api.RunResult
	stderr := out.writer(x.obs, StreamStderr)
	var tail *tailWriter
	if x.plan.CompileFailedMarker != "" {
		tail = &tailWriter{next: stderr}
		stderr = tail
	}
	limit := int64(x.lim.MemoryLimitMB) * mb
	watch, done := r.track(x.req.id, api.PhaseRunning, limit)
	defer done()
	pr, err := r.proc.Run(runCtx, process.Spec{
		Args:             args,
		Dir:              x.dir,
		Env:              x.env,
		Stdin:            stdin,
		Stdout:           out.writer(x.obs, StreamStdout),
		Stderr:           stderr,
		MemoryLimitBytes: limit,
		Watch:            watch,
		MeasurePeak:      true,
		StackBytes:       stackBytes(limit),
	})
	if err != nil {
		res.Status, res.Message = api.StatusInternalError, fmt.Sprintf("start program: %v", err)
		return res
	}
	res.RunTimeMs = ptr(pr.Duration.Milliseconds())
	if pr.PeakMemoryBytes > 0 {
		res.PeakMemoryBytes = ptr(pr.PeakMemoryBytes)
		res.PeakMemoryAtMost = pr.PeakMemoryAtMost
	}
	res.Truncated = out.Exceeded()

	switch {
	case pr.MemoryExceeded:
		res.Status = api.StatusMemoryLimitExceeded
		res.Message = fmt.Sprintf("Memory limit of %d MB exceeded; the program was killed.", x.lim.MemoryLimitMB)
	case res.Truncated:
		res.Status = api.StatusOutputLimitExceeded
		res.Message = fmt.Sprintf("Output limit of %d MB reached; the program was stopped.", x.lim.OutputLimitMB)
	case pr.Killed && timedOut.Load(): // killed by the timer, not a program ending as it fired
		res.Status = api.StatusTimeLimitExceeded
		res.Message = fmt.Sprintf("Time limit of %d s exceeded; the program was stopped.", x.lim.TimeLimitSec)
	case pr.Killed:
		res.Status = api.StatusStopped
	case pr.ExitCode != 0 && tail != nil && tail.endsWith(x.plan.CompileFailedMarker):
		res.Status, res.ExitCode = api.StatusCompileError, ptr(pr.ExitCode)
	case pr.ExitCode != 0:
		res.Status, res.ExitCode = api.StatusRuntimeError, ptr(pr.ExitCode)
		if pr.Signal != "" {
			res.Message = "Terminated by signal: " + pr.Signal
		}
	default:
		res.Status, res.ExitCode = api.StatusSuccess, ptr(0)
	}
	return res
}

func (r *Runner) resolveLanguage(req Request) (language.Definition, error) {
	if req.Language != "" {
		def, ok := r.langs.Get(req.Language)
		if !ok {
			return language.Definition{}, fmt.Errorf("unknown language %q", req.Language)
		}
		return def, nil
	}
	def, ok := r.langs.ByFileName(req.FileName)
	if !ok {
		return language.Definition{}, fmt.Errorf("cannot detect the language of %q; pick a language", req.FileName)
	}
	return def, nil
}

// writeHelper writes a language's helper source (batch or interactive) next to the
// user's file.
func writeHelper(dir string, h *language.HelperFile, interactive bool) (string, error) {
	path := filepath.Join(dir, h.Name)
	if err := os.WriteFile(path, []byte(h.For(interactive)), 0o600); err != nil {
		return "", fmt.Errorf("write helper: %w", err)
	}
	return path, nil
}

// validateInput checks what the program is given: STDIN and the cases' inputs, each at
// most api.MaxTestBytes.
func validateInput(req Request) error {
	if len(req.Stdin) > api.MaxTestBytes {
		return fmt.Errorf("the input is larger than %d KB", api.MaxTestBytes>>10)
	}
	if len(req.Cases) == 0 {
		return nil
	}
	if req.Interactive {
		return errors.New("test cases can't be combined with interactive input")
	}
	if len(req.Cases) > api.MaxRunInputs {
		return fmt.Errorf("at most %d inputs per run", api.MaxRunInputs)
	}
	for i, c := range req.Cases {
		if len(c) > api.MaxTestBytes {
			return fmt.Errorf("test case %d: input is larger than %d KB", i+1, api.MaxTestBytes>>10)
		}
	}
	return nil
}

func validateFileName(name string) error {
	switch {
	case name == "", name == ".", name == "..":
		return errors.New("fileName is required")
	case len(name) > 255:
		return errors.New("fileName is too long")
	case strings.ContainsAny(name, "/\\\x00"):
		return errors.New("fileName must be a plain file name without directories")
	}
	return nil
}

// outputPath returns where a source file's build goes (a program, or a folder the compiler
// makes), avoiding a clash with it.
func outputPath(dir, fileName string) string {
	stem := strings.TrimSuffix(fileName, filepath.Ext(fileName))
	if stem == "" {
		stem = "program"
	}
	out := stem
	if out == fileName {
		out = stem + "-bin"
	}
	return filepath.Join(dir, out)
}

// stackBytes is a program's stack limit: 256 MB, as judges often allow, but never more
// than its memory limit (the stack's pages count towards it anyway).
func stackBytes(memoryLimit int64) int64 {
	const judgeStack = 256 << 20
	if memoryLimit > 0 && memoryLimit < judgeStack {
		return memoryLimit
	}
	return judgeStack
}

// timeLimit is ctx, cancelled after limit (0 = no limit); timedOut tells whether that's
// why it ended (not a Stop). Call stop when done.
func timeLimit(ctx context.Context, limit time.Duration) (_ context.Context, timedOut *atomic.Bool, stop func()) {
	timedOut = new(atomic.Bool)
	if limit <= 0 {
		return ctx, timedOut, func() {}
	}
	limited, cancel := context.WithCancel(ctx)
	timer := time.AfterFunc(limit, func() {
		timedOut.Store(true)
		cancel()
	})
	return limited, timedOut, func() {
		timer.Stop()
		cancel()
	}
}
