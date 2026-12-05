// Package runner implements the run pipeline: resolve the language, prepare a fresh temp
// directory, compile, run under limits, and build the result.
package runner

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"milli/internal/api"
	"milli/internal/language"
	"milli/internal/process"
	"milli/internal/toolchain"
)

const (
	// compileOutputMax is the sane internal cap for compiler output (no kill, just dropped).
	compileOutputMax = 1 << 20
	tempDirName      = "milli-runs"
	mb               = 1 << 20
)

var errOutputLimit = errors.New("output limit exceeded")

// Request is one run request.
type Request struct {
	FileName string
	Language string // "" = detect from the file extension
	Content  string
	Stdin    string
	// Interactive keeps stdin open after Stdin: StdinStream supplies the rest of the input,
	// and the language's interactive helper (unbuffered output) is compiled in.
	Interactive bool
	StdinStream io.Reader
	// Cases runs the compiled program once per input instead of once with Stdin; the sink
	// learns about each case through CaseListener.
	Cases []string
	// Shown in the list of running programs (streamed runs).
	Path   string // workspace-relative path of the file
	Folder string // the open folder
	Client string // the browser tab that started the run
	// ID is the run id for RunStream ("" = a new one); see NewRunID.
	ID string

	runID string // set by RunStream; tags the run's processes
}

// PhaseListener is implemented by sinks that want to know when compiling or running starts.
type PhaseListener interface {
	Phase(phase string)
}

// CaseListener is implemented by sinks of test case runs: output written between
// CaseStart(i) and CaseResult(i, …) belongs to case i.
type CaseListener interface {
	CaseStart(i int)
	CaseResult(i int, res api.RunResult)
}

// SettingsProvider returns the current (disk-backed) settings at run time.
type SettingsProvider interface {
	Settings() (api.Settings, error)
}

// Detector resolves the compiler or interpreter a run of a language uses.
type Detector interface {
	Resolve(ctx context.Context, def language.Definition, ls api.LanguageSettings) toolchain.Status
}

// Config holds the Runner's dependencies.
type Config struct {
	Languages *language.Registry
	Detector  Detector
	Settings  SettingsProvider
	Process   process.ProcessRunner
	Mode      RunMode // nil = SingleFileMode
	TempRoot  string  // "" = <os temp>/milli-runs
}

// Runner executes run requests.
type Runner struct {
	langs    *language.Registry
	detector Detector
	settings SettingsProvider
	proc     process.ProcessRunner
	mode     RunMode
	tempRoot string
	live     liveRuns  // interactive runs accepting stdin, by run id
	active   activeSet // compilers and programs running now
	reg      registry  // streamed runs in progress
}

// New creates a Runner and removes leftovers from previous runs in its temp root.
func New(cfg Config) (*Runner, error) {
	r := &Runner{
		langs:    cfg.Languages,
		detector: cfg.Detector,
		settings: cfg.Settings,
		proc:     cfg.Process,
		mode:     cfg.Mode,
		tempRoot: cfg.TempRoot,
	}
	if r.mode == nil {
		r.mode = SingleFileMode{}
	}
	if r.tempRoot == "" {
		r.tempRoot = filepath.Join(os.TempDir(), tempDirName)
	}
	if err := os.RemoveAll(r.tempRoot); err != nil {
		return nil, fmt.Errorf("clean temp run dir: %w", err)
	}
	if err := os.MkdirAll(r.tempRoot, 0o700); err != nil {
		return nil, fmt.Errorf("create temp run dir: %w", err)
	}
	return r, nil
}

// RunBuffered executes a request and returns the result with all output included (v1).
func (r *Runner) RunBuffered(ctx context.Context, req Request) api.RunResult {
	sink := NewBufferSink()
	res := r.Run(ctx, req, sink)
	res.CompileOutput = sink.String(StreamCompile)
	res.Stdout = sink.String(StreamStdout)
	res.Stderr = sink.String(StreamStderr)
	return res
}

// Run executes a request, writing output to sink as it is produced, and returns the
// result without output fields. Cancelling ctx (e.g. the HTTP client aborting) kills the
// process tree and yields status "stopped".
func (r *Runner) Run(ctx context.Context, req Request, sink OutputSink) api.RunResult {
	if err := validateFileName(req.FileName); err != nil {
		return failure(api.StatusInvalidRequest, err.Error())
	}
	if err := validateCases(req); err != nil {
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
	if !tool.Available {
		return failure(api.StatusToolchainMissing, toolchain.MissingMessage(def, tool))
	}
	flags, err := language.ParseFlags(st.Languages[def.ID].Flags)
	if err != nil {
		return failure(api.StatusInvalidRequest, fmt.Sprintf("%s flags: %v", def.Name, err))
	}

	dir, err := os.MkdirTemp(r.tempRoot, "run-")
	if err != nil {
		return failure(api.StatusInternalError, fmt.Sprintf("create run dir: %v", err))
	}
	defer os.RemoveAll(dir)

	strip := pathStripper(dir)
	stripped := &strippingSink{next: sink, strip: strip}

	res := r.execute(ctx, execution{
		def:   def,
		tool:  tool.Command,
		flags: flags,
		dir:   dir,
		req:   req,
		sink:  stripped,
		lim:   st.Limits,
	})
	res.Message = strip(res.Message)
	return res
}

type execution struct {
	def   language.Definition
	tool  []string
	flags []string
	dir   string
	req   Request
	sink  OutputSink
	lim   api.LimitSettings
}

func (r *Runner) execute(ctx context.Context, x execution) api.RunResult {
	src, err := r.mode.Prepare(ctx, x.dir, x.req)
	if err != nil {
		return failure(api.StatusInternalError, err.Error())
	}
	vars := language.Vars{Tool: x.tool, Flags: x.flags, Src: src, Out: outputPath(x.dir, x.req.FileName)}
	if x.def.Helper != nil {
		if vars.Helper, err = writeHelper(x.dir, x.def.Helper, x.req.Interactive); err != nil {
			return failure(api.StatusInternalError, err.Error())
		}
	}
	env := append(os.Environ(), x.def.Env...)
	phase, _ := x.sink.(PhaseListener)

	var res api.RunResult
	if x.def.Compiled() {
		if phase != nil {
			phase.Phase(api.PhaseCompiling)
		}
		ok, compileRes := r.compile(ctx, x, vars, env)
		res = compileRes
		if !ok {
			return res
		}
	}

	args, err := language.Expand(x.def.Run, vars)
	if err != nil {
		return failure(api.StatusInternalError, fmt.Sprintf("run command: %v", err))
	}
	if phase != nil {
		phase.Phase(api.PhaseRunning)
	}
	if len(x.req.Cases) > 0 {
		return r.runCases(ctx, x, args, env, res)
	}

	var stdin io.Reader = strings.NewReader(x.req.Stdin)
	if x.req.Interactive && x.req.StdinStream != nil {
		stdin = io.MultiReader(stdin, x.req.StdinStream)
	}
	run := r.runProgram(ctx, x, args, env, stdin, x.sink)
	run.CompileTimeMs = res.CompileTimeMs
	return run
}

// runCases runs the compiled program once per test case, in order. A failing case doesn't
// stop the others; stopping the run does. The returned result carries the compile time and
// the overall status: success once every case ran, stopped if the run was stopped.
func (r *Runner) runCases(ctx context.Context, x execution, args, env []string, res api.RunResult) api.RunResult {
	cases, _ := x.sink.(CaseListener)
	res.Status = api.StatusSuccess
	for i, input := range x.req.Cases {
		if ctx.Err() != nil {
			res.Status = api.StatusStopped
			return res
		}
		if cases != nil {
			cases.CaseStart(i)
		}
		cr := r.runProgram(ctx, x, args, env, strings.NewReader(input), x.sink)
		if cases != nil {
			cases.CaseResult(i, cr)
		}
		if cr.Status == api.StatusStopped {
			res.Status = api.StatusStopped
			return res
		}
	}
	return res
}

// runProgram runs the program once under the limits (output limit per run).
func (r *Runner) runProgram(ctx context.Context, x execution, args, env []string, stdin io.Reader, sink OutputSink) api.RunResult {
	runCtx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	out := newBudget(int64(x.lim.OutputLimitMB)*mb, func() { cancel(errOutputLimit) })

	var res api.RunResult
	stderr := io.Writer(out.writer(sink, StreamStderr))
	var tail *tailWriter
	if x.def.CompileFailedMarker != "" {
		tail = &tailWriter{next: stderr}
		stderr = tail
	}
	limit := int64(x.lim.MemoryLimitMB) * mb
	watch, done := r.track(x.req.runID, x.req.FileName, api.PhaseRunning, limit)
	defer done()
	pr, err := r.proc.Run(runCtx, process.Spec{
		Args:             args,
		Dir:              x.dir,
		Env:              env,
		Stdin:            stdin,
		Stdout:           out.writer(sink, StreamStdout),
		Stderr:           stderr,
		MemoryLimitBytes: limit,
		Watch:            watch,
		MeasurePeak:      true,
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
	case pr.Killed:
		res.Status = api.StatusStopped
	case pr.ExitCode != 0 && tail != nil && tail.endsWith(x.def.CompileFailedMarker):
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

// compile runs the compile step. ok is false when the pipeline must stop; res then holds
// the final result, otherwise it carries the compile time.
func (r *Runner) compile(ctx context.Context, x execution, vars language.Vars, env []string) (bool, api.RunResult) {
	args, err := language.Expand(x.def.Compile, vars)
	if err != nil {
		return false, failure(api.StatusInternalError, fmt.Sprintf("compile command: %v", err))
	}
	cw := newBudget(compileOutputMax, nil).writer(x.sink, StreamCompile)
	watch, done := r.track(x.req.runID, x.req.FileName, api.PhaseCompiling, 0)
	defer done()
	pr, err := r.proc.Run(ctx, process.Spec{
		Args:   args,
		Dir:    x.dir,
		Env:    env,
		Stdout: cw,
		Stderr: cw,
		Watch:  watch,
	})
	if err != nil {
		return false, failure(api.StatusInternalError, fmt.Sprintf("start compiler: %v", err))
	}
	res := api.RunResult{CompileTimeMs: ptr(pr.Duration.Milliseconds())}
	switch {
	case pr.Killed:
		res.Status, res.Message = api.StatusStopped, "Stopped during compilation."
		return false, res
	case pr.ExitCode != 0:
		res.Status, res.ExitCode = api.StatusCompileError, ptr(pr.ExitCode)
		return false, res
	}
	return true, res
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

// writeHelper writes a language helper source (batch or interactive variant) next to the
// user's file.
func writeHelper(dir string, h *language.HelperFile, interactive bool) (string, error) {
	path := filepath.Join(dir, h.Name)
	if err := os.WriteFile(path, []byte(h.For(interactive)), 0o600); err != nil {
		return "", fmt.Errorf("write helper: %w", err)
	}
	return path, nil
}

func validateCases(req Request) error {
	if len(req.Cases) == 0 {
		return nil
	}
	if req.Interactive {
		return errors.New("test cases can't be combined with interactive input")
	}
	if len(req.Cases) > api.MaxTestCases {
		return fmt.Errorf("at most %d test cases per run", api.MaxTestCases)
	}
	for i, c := range req.Cases {
		if len(c) > api.MaxTestCaseBytes {
			return fmt.Errorf("test case %d: input is larger than %d KB", i+1, api.MaxTestCaseBytes/1024)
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

// outputPath returns the executable path for a source file, avoiding a clash with it.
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

// pathStripper removes the temp dir prefix (in every spelling) from output, so messages
// show just the file name.
func pathStripper(dir string) func(string) string {
	prefixes := []string{dir}
	if real, err := filepath.EvalSymlinks(dir); err == nil && real != dir {
		prefixes = append(prefixes, real)
	}
	var olds []string
	for _, p := range prefixes {
		olds = append(olds, p+string(filepath.Separator))
		if slash := filepath.ToSlash(p) + "/"; slash != olds[len(olds)-1] {
			olds = append(olds, slash)
		}
	}
	pairs := make([]string, 0, len(olds)*2)
	for _, o := range olds {
		pairs = append(pairs, o, "")
	}
	replacer := strings.NewReplacer(pairs...)
	return replacer.Replace
}

// strippingSink rewrites temp dir paths before passing output on. Chunks are stripped
// independently; a path split across two chunks is left as is (rare and harmless).
type strippingSink struct {
	next  OutputSink
	strip func(string) string
}

func (s *strippingSink) Write(stream Stream, p []byte) {
	s.next.Write(stream, []byte(s.strip(string(p))))
}

// Phase forwards phase changes to the wrapped sink.
func (s *strippingSink) Phase(phase string) {
	if l, ok := s.next.(PhaseListener); ok {
		l.Phase(phase)
	}
}

// CaseStart forwards test case boundaries to the wrapped sink.
func (s *strippingSink) CaseStart(i int) {
	if l, ok := s.next.(CaseListener); ok {
		l.CaseStart(i)
	}
}

// CaseResult forwards a test case's result to the wrapped sink.
func (s *strippingSink) CaseResult(i int, res api.RunResult) {
	if l, ok := s.next.(CaseListener); ok {
		res.Message = s.strip(res.Message)
		l.CaseResult(i, res)
	}
}

func failure(status, msg string) api.RunResult {
	return api.RunResult{Status: status, Message: msg}
}

func ptr[T any](v T) *T { return &v }

var _ io.Writer = (*capWriter)(nil)

// tailWriter passes writes on and keeps the last few hundred bytes, to recognise a
// language's "compilation failed" line at the end of stderr.
type tailWriter struct {
	next io.Writer
	buf  []byte
}

const tailKeep = 512

func (w *tailWriter) Write(p []byte) (int, error) {
	w.buf = append(w.buf, p...)
	if len(w.buf) > tailKeep {
		w.buf = w.buf[len(w.buf)-tailKeep:]
	}
	return w.next.Write(p)
}

func (w *tailWriter) endsWith(line string) bool {
	return strings.HasSuffix(strings.TrimRight(string(w.buf), " \t\r\n"), line)
}
