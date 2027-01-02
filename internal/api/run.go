package api

// RunRequest is the body of POST /run/start.
type RunRequest struct {
	FileName string `json:"fileName"` // base name only, e.g. "main.cpp"
	Language string `json:"language"` // language id; "" means detect from the extension
	Content  string `json:"content"`
	Stdin    string `json:"stdin"`
	// Interactive keeps the program's stdin open after Stdin, so more input can be sent
	// with POST /run/{id}/stdin while it runs.
	Interactive bool `json:"interactive,omitempty"`
	// Path is the file's workspace-relative path and Client the browser tab's id; both are
	// shown in the list of running programs. A tab runs one program at a time.
	Path   string `json:"path,omitempty"`
	Client string `json:"client,omitempty"`
	// Cases runs the program once per input (compiled once), instead of once with Stdin.
	// Not with Interactive. At most MaxRunInputs, each input at most MaxTestBytes.
	Cases []string `json:"cases,omitempty"`
	// Rebuild compiles even when a build of the same code is kept, and keeps the new one.
	Rebuild bool `json:"rebuild,omitempty"`
}

// RunEventType is what a run event says. A run's events reach the page that started it as
// "run" events on its event stream (GET /events; see PageRunEvent).
type RunEventType string

// Types of run event.
const (
	RunEventStarted RunEventType = "started" // first event; carries the run id
	RunEventPhase   RunEventType = "phase"   // "compiling" or "running"
	RunEventOutput  RunEventType = "output"  // a chunk of compile output, stdout or stderr
	RunEventResult  RunEventType = "result"  // last event; output fields are empty (already streamed)
	// Test case runs: each case starts with "caseStart", its output events carry Case, and
	// it ends with "caseResult" (Result without output fields). The final "result" carries
	// the compile step and the overall status.
	RunEventCaseStart  RunEventType = "caseStart"
	RunEventCaseResult RunEventType = "caseResult"
)

// RunPhase is what a run is doing.
type RunPhase string

// Run phases.
const (
	PhaseCompiling RunPhase = "compiling"
	PhaseRunning   RunPhase = "running"
)

// OutputStream is where a run's output came from.
type OutputStream string

// Output streams.
const (
	StreamCompile OutputStream = "compile"
	StreamStdout  OutputStream = "stdout"
	StreamStderr  OutputStream = "stderr"
)

// RunEvent is one step of a run: it started, changed phase, printed output, or ended. Which
// fields each type carries is written out for the page in web/src/api/types.ts.
type RunEvent struct {
	Type   RunEventType `json:"type"`
	ID     string       `json:"id,omitempty"`
	Phase  RunPhase     `json:"phase,omitempty"`
	Stream OutputStream `json:"stream,omitempty"`
	Data   string       `json:"data,omitempty"`
	Result *RunResult   `json:"result,omitempty"`
	Case   *int         `json:"case,omitempty"` // test case index (test case runs)
}

// RunList is the response of GET /runs and each "runs" event of GET /events: every run in
// progress on this server, from every browser tab.
type RunList struct {
	Now  int64     `json:"now"` // server time, Unix ms (for elapsed times)
	Runs []RunInfo `json:"runs"`
}

// RunInfo describes a run in progress.
type RunInfo struct {
	ID          string   `json:"id"`
	File        string   `json:"file"`            // source file name
	Path        string   `json:"path"`            // workspace-relative path ("" if unknown)
	Folder      string   `json:"folder"`          // the open folder when it started
	Client      string   `json:"client"`          // the browser tab that started it
	StartedAt   int64    `json:"startedAt"`       // Unix ms
	Phase       RunPhase `json:"phase,omitempty"` // none while starting, and between steps
	Interactive bool     `json:"interactive"`
	Cases       int      `json:"cases"` // test cases (test case runs)
	// Resource use of its compiler or program now. CPUPercent is like top: 100 = one core.
	CPUPercent       float64 `json:"cpuPercent"`
	MemoryBytes      int64   `json:"memoryBytes"`
	MemoryLimitBytes int64   `json:"memoryLimitBytes"` // while compiling: the compiler's
}

// RunStarted is the response of POST /run/start. The run's events then arrive on the
// page's event stream (GET /events) as "run" events.
type RunStarted struct {
	ID string `json:"id"`
}

// PageRunEvent is a "run" event on a page's event stream: a run event plus its run id.
type PageRunEvent struct {
	Run string `json:"run"`
	RunEvent
}

// StdinRequest is the body of POST /run/{id}/stdin.
type StdinRequest struct {
	Data string `json:"data"`
	EOF  bool   `json:"eof,omitempty"` // close the program's stdin after Data
}

// RunStatus is how a run, or one of its test cases, ended.
type RunStatus string

// Run statuses.
const (
	StatusSuccess             RunStatus = "success"
	StatusCompileError        RunStatus = "compile_error"
	StatusRuntimeError        RunStatus = "runtime_error"
	StatusStopped             RunStatus = "stopped"
	StatusMemoryLimitExceeded RunStatus = "memory_limit_exceeded"
	StatusTimeLimitExceeded   RunStatus = "time_limit_exceeded"
	StatusOutputLimitExceeded RunStatus = "output_limit_exceeded"
	StatusToolchainMissing    RunStatus = "toolchain_missing"
	StatusInvalidRequest      RunStatus = "invalid_request"
	StatusInternalError       RunStatus = "internal_error"
)

// RunResult is how a run (or one test case) ended. In "result" and "caseResult" events the
// output fields are empty: the output has already arrived as "output" events.
type RunResult struct {
	Status        RunStatus `json:"status"`
	CompileOutput string    `json:"compileOutput"`
	Stdout        string    `json:"stdout"`
	Stderr        string    `json:"stderr"`
	ExitCode      *int      `json:"exitCode"`
	CompileTimeMs *int64    `json:"compileTimeMs"`
	// BuildReused: the code was built before unchanged, so that build ran (no compile).
	BuildReused bool   `json:"buildReused"`
	RunTimeMs   *int64 `json:"runTimeMs"`
	// PeakMemoryBytes is the most memory the program held at once; nil when not known
	// (the program was stopped or killed, or didn't get to run).
	PeakMemoryBytes *int64 `json:"peakMemoryBytes"`
	// PeakMemoryAtMost means the program used PeakMemoryBytes or less (it used less than
	// the few MB that can be measured).
	PeakMemoryAtMost bool   `json:"peakMemoryAtMost"`
	Truncated        bool   `json:"truncated"`
	Message          string `json:"message"`
}
