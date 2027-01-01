package api

// RunRequest is the body of POST /run/start.
type RunRequest struct {
	FileName string `json:"fileName"` // base name only, e.g. "main.cpp"
	Language string `json:"language"` // language id; "" means detect from the extension
	Content  string `json:"content"`
	Stdin    string `json:"stdin"`
	// Interactive keeps the program's stdin open after Stdin, so more input can be sent
	// with POST /run/{id}/stdin while it runs.
	Interactive bool `json:"interactive"`
	// Path is the file's workspace-relative path and Client the browser tab's id; both are
	// shown in the list of running programs. A tab runs one program at a time.
	Path   string `json:"path,omitempty"`
	Client string `json:"client,omitempty"`
	// Cases runs the program once per input (compiled once), instead of once with Stdin.
	// Not with Interactive. At most MaxTestCases, each input at most MaxTestBytes.
	Cases []string `json:"cases,omitempty"`
	// Rebuild compiles even when a build of the same code is kept, and keeps the new one.
	Rebuild bool `json:"rebuild,omitempty"`
}

// Types of run event. A run's events reach the page that started it as "run" events on
// its event stream (GET /events; see PageRunEvent).
const (
	RunEventStarted = "started" // first event; carries the run id
	RunEventPhase   = "phase"   // "compiling" or "running"
	RunEventOutput  = "output"  // a chunk of compile output, stdout or stderr
	RunEventResult  = "result"  // last event; output fields are empty (already streamed)
	// Test case runs: each case starts with "caseStart", its output events carry Case, and
	// it ends with "caseResult" (Result without output fields). The final "result" carries
	// the compile step and the overall status.
	RunEventCaseStart  = "caseStart"
	RunEventCaseResult = "caseResult"
)

// Run phases and output streams in run events.
const (
	PhaseCompiling = "compiling"
	PhaseRunning   = "running"
	StreamCompile  = "compile"
	StreamStdout   = "stdout"
	StreamStderr   = "stderr"
)

// RunEvent is one step of a run: it started, changed phase, printed output, or ended.
type RunEvent struct {
	Type   string     `json:"type"`
	ID     string     `json:"id,omitempty"`
	Phase  string     `json:"phase,omitempty"`
	Stream string     `json:"stream,omitempty"`
	Data   string     `json:"data,omitempty"`
	Result *RunResult `json:"result,omitempty"`
	Case   *int       `json:"case,omitempty"` // test case index (test case runs)
}

// RunList is the response of GET /runs and each "runs" event of GET /events: every run in
// progress on this server, from every browser tab.
type RunList struct {
	Now  int64     `json:"now"` // server time, Unix ms (for elapsed times)
	Runs []RunInfo `json:"runs"`
}

// RunInfo describes a run in progress.
type RunInfo struct {
	ID          string `json:"id"`
	File        string `json:"file"`      // source file name
	Path        string `json:"path"`      // workspace-relative path ("" if unknown)
	Folder      string `json:"folder"`    // the open folder when it started
	Client      string `json:"client"`    // the browser tab that started it
	StartedAt   int64  `json:"startedAt"` // Unix ms
	Phase       string `json:"phase"`     // "compiling", "running" or "" (starting / between steps)
	Interactive bool   `json:"interactive"`
	Cases       int    `json:"cases"` // test cases (test case runs)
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
	EOF  bool   `json:"eof"` // close the program's stdin after Data
}

// Run statuses.
const (
	StatusSuccess             = "success"
	StatusCompileError        = "compile_error"
	StatusRuntimeError        = "runtime_error"
	StatusStopped             = "stopped"
	StatusMemoryLimitExceeded = "memory_limit_exceeded"
	StatusTimeLimitExceeded   = "time_limit_exceeded"
	StatusOutputLimitExceeded = "output_limit_exceeded"
	StatusToolchainMissing    = "toolchain_missing"
	StatusInvalidRequest      = "invalid_request"
	StatusInternalError       = "internal_error"
)

// RunResult is how a run (or one test case) ended. In "result" and "caseResult" events the
// output fields are empty: the output has already arrived as "output" events.
type RunResult struct {
	Status        string `json:"status"`
	CompileOutput string `json:"compileOutput"`
	Stdout        string `json:"stdout"`
	Stderr        string `json:"stderr"`
	ExitCode      *int   `json:"exitCode"`
	CompileTimeMs *int64 `json:"compileTimeMs"`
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
