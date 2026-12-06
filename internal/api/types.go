// Package api defines the JSON request/response shapes of the /api/v1 contract.
// These types are shared by the HTTP handlers; the frontend mirrors them in web/src/api/types.ts.
package api

// APIVersion is the version of the HTTP contract.
const APIVersion = "v1"

// ErrorBody is the consistent error envelope: { "error": { "code", "message" } }.
type ErrorBody struct {
	Error ErrorDetail `json:"error"`
}

// ErrorDetail carries a machine-readable code and a human-readable message.
type ErrorDetail struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	// Paths lists the affected files where relevant (POST /workspace/move conflicts).
	Paths []string `json:"paths,omitempty"`
}

// Error codes used across the API.
const (
	CodeBadRequest    = "bad_request"
	CodeUnauthorized  = "unauthorized"
	CodeForbidden     = "forbidden"
	CodeNotFound      = "not_found"
	CodeConflict      = "conflict"       // file changed on disk since baseVersion (409)
	CodeExists        = "already_exists" // create/rename target exists (409)
	CodeRunNotFound   = "run_not_found"  // stdin for a run that ended or never existed (404)
	CodeStdinClosed   = "stdin_closed"   // stdin was already closed (EOF sent) (409)
	CodeBinaryFile    = "binary_file"    // file is not text (422)
	CodeFileTooLarge  = "file_too_large" // file exceeds 5 MB (422)
	CodeCaseTooLarge  = "case_too_large" // a test case exceeds MaxTestCaseBytes (413)
	CodeTooManyRuns   = "too_many_runs"  // too many programs running (in the tab or in total) (429)
	CodeInvalidPath   = "invalid_path"   // absolute, "..", or escapes the root (400)
	CodeOpenElsewhere = "open_elsewhere" // the editor is open in another tab, browser or device (409)
	CodeInternal      = "internal_error"
)

// ClaimRequest is the body of POST /pages/{client}/claim: the page asks for the editor
// (Milli is open in one place at a time). Takeover takes it from the page that has it.
type ClaimRequest struct {
	Takeover bool `json:"takeover"`
}

// Info is returned by GET /info.
type Info struct {
	Name       string `json:"name"`
	Version    string `json:"version"`
	APIVersion string `json:"apiVersion"`
	OS         string `json:"os"`
}

// Language is one entry of GET /languages.
type Language struct {
	ID           string   `json:"id"`
	Name         string   `json:"name"`
	Extensions   []string `json:"extensions"`
	MonacoID     string   `json:"monacoId"`
	Kind         string   `json:"kind"` // "compiled" | "interpreted"
	DefaultFlags string   `json:"defaultFlags"`
	Available    bool     `json:"available"`
	Version      string   `json:"version"` // first line of the version output; "" when unavailable
	// Program is the compiler/interpreter a run uses, or the usual one ("g++") when none
	// was found.
	Program string `json:"program"`
	// DefaultProgram is the usual program for the language ("g++").
	DefaultProgram string `json:"defaultProgram"`
	// Versions are the compilers/interpreters found, with the user's added paths: the
	// usual family first (GCC before Clang), newest first. The first is "Latest".
	Versions []LanguageVersion `json:"versions"`
	// Selected is the id of the version a run uses ("" when none was found).
	Selected string `json:"selected"`
	// PinMissing: the version picked in the top bar isn't there any more; Latest is used.
	PinMissing bool `json:"pinMissing"`
	// AddedPaths are the user's paths in the order set, each with why it isn't listed ("" if it is).
	AddedPaths []AddedPath `json:"addedPaths"`
	// Skipped are the folders skipped, in the order set, each with how many it hides.
	Skipped []SkippedFolder `json:"skipped"`
}

// SkippedFolder is one of the folders a language skips, with how many programs it hides.
type SkippedFolder struct {
	Path   string `json:"path"`
	Hidden int    `json:"hidden"`
}

// LanguageVersion is one compiler or interpreter found for a language.
type LanguageVersion struct {
	// ID is the program's path; settings' program pins it.
	ID string `json:"id"`
	// Program is the path for display, with the home folder as "~".
	Program string `json:"program"`
	// Label is how it is shown: "3.14.0", or "GCC 14.2.0" / "Clang 19.1.7" / "PyPy 3.10.14".
	Label string `json:"label"`
	// Line is the first line of its version output.
	Line  string `json:"line"`
	Added bool   `json:"added"` // one of the user's paths
	// AddedAs is the user's path as typed in Settings, when Added.
	AddedAs string `json:"addedAs,omitempty"`
}

// AddedPath is one of the user's paths for a language, with why it isn't listed.
type AddedPath struct {
	Path    string `json:"path"`
	Problem string `json:"problem,omitempty"` // "" when it is listed
}

// Settings is the global settings document (GET/PUT /settings).
type Settings struct {
	Editor    EditorSettings              `json:"editor" toml:"editor"`
	Languages map[string]LanguageSettings `json:"languages" toml:"languages" comment:"Per language: flags; paths (programs you added); program (the version picked, \"\" = the latest);\nskip (folders or patterns, like */uv/*, whose versions aren't listed)."`
	Limits    LimitSettings               `json:"limits" toml:"limits"`
	Terminal  TerminalSettings            `json:"terminal" toml:"terminal"`
	// Keybindings overrides default shortcuts: action id → key combo such as "Mod+Shift+K".
	// "Mod" is Ctrl (Cmd in a browser on a Mac); an empty combo unbinds the action. Defaults live with
	// the action list in the frontend.
	Keybindings map[string]string `json:"keybindings" toml:"keybindings" comment:"Shortcuts you changed: action = \"Mod+Shift+K\" (Mod is Ctrl, ⌘ on a Mac; \"\" removes the shortcut)."`
}

// EditorSettings configure the Monaco editor and the UI theme.
type EditorSettings struct {
	FontSize int    `json:"fontSize" toml:"font_size" comment:"8 to 32"`        // 8–32
	Theme    string `json:"theme" toml:"theme" comment:"\"dark\" or \"light\""` // "light" | "dark"
	// ColorThemes holds the color theme picked for each engine: engine id → theme id. Each
	// engine has its own themes (the frontend owns the catalogs); a missing entry or
	// "default" follows the light/dark Theme.
	ColorThemes map[string]string `json:"colorThemes" toml:"color_themes" comment:"Colour theme for each editor engine; \"default\" follows the theme."`
	WordWrap    bool              `json:"wordWrap" toml:"word_wrap"`
	TabSize     int               `json:"tabSize" toml:"tab_size" comment:"2, 4 or 8"`                                                   // 2 | 4 | 8
	Engine      string            `json:"engine" toml:"engine" comment:"\"monaco\", \"codemirror\", \"ace\" or \"prism\" (Lightweight)"` // "monaco" | "codemirror" | "ace" | "prism"
	// SmoothCaret animates cursor movement (engines with a custom-drawn caret only).
	SmoothCaret bool `json:"smoothCaret" toml:"smooth_caret"`
	Minimap     bool `json:"minimap" toml:"minimap"`
	// FontFamily is an installed font family (from GET /fonts); "" = the system monospace font.
	FontFamily string `json:"fontFamily" toml:"font_family" comment:"An installed font; \"\" = the system's monospace font"`
	// ShowSystemUsage shows the machine's CPU and memory use, the open folder's size and
	// the running program's usage in the status bar.
	ShowSystemUsage bool `json:"showSystemUsage" toml:"show_system_usage"`
	// GitChanges marks files changed since the last commit in the explorer (in a git
	// repository) and offers Show Changes.
	GitChanges bool `json:"gitChanges" toml:"git_changes"`
	// Accent colours Run, the active tab, selection and focus; lighter and darker shades
	// are worked out from it for each theme.
	Accent string `json:"accent" toml:"accent" comment:"Accent colour, as #rrggbb"`
	// StatusBarHidden lists the status bar items turned off (right-click the status bar).
	// Items not listed show, so new ones appear by default. System usage has its own switch.
	StatusBarHidden []string `json:"statusBarHidden" toml:"status_bar_hidden" comment:"Status bar items to hide: save, cursor, indent, runs, engine, colors, theme, font-size"`
	// UIFont is the font of the app itself (menus, panels, buttons); "" = Inter, built in.
	UIFont string `json:"uiFont" toml:"ui_font" comment:"Font for the app itself; \"\" = Inter (built in)"`
}

// LanguageSettings hold per-language user settings.
type LanguageSettings struct {
	Flags string `json:"flags" toml:"flags"`
	// Paths are compilers or interpreters the user added, listed with the ones milli finds:
	// each one program, a full path ("/opt/jdk-25/bin/java", "~/venvs/ml/bin/python") or a
	// name on PATH ("python3.12").
	Paths []string `json:"paths,omitempty" toml:"paths,omitempty"`
	// Program is the version picked in the top bar (a version's id); "" uses the latest.
	Program string `json:"program,omitempty" toml:"program,omitempty"`
	// Skip are folders not to look in: programs found inside them (or linking into them)
	// aren't listed ("~/.local/share/uv"). The user's own paths are always listed.
	Skip []string `json:"skip,omitempty" toml:"skip,omitempty"`
	// Path is the single path of older settings; it moves into Paths and Program on load.
	Path string `json:"path,omitempty" toml:"path,omitempty"`
}

// TerminalSettings configure the built-in terminal.
type TerminalSettings struct {
	Enabled bool `json:"enabled" toml:"enabled"`
	// AllowRemote lets the terminal work while milli accepts connections from other
	// machines (--host other than this machine, or a public URL). Off by default: a
	// terminal is a shell for whoever has the link.
	AllowRemote bool `json:"allowRemote" toml:"allow_remote" comment:"Allow the terminal while Milli is reachable from other machines"`
	// Mode is where it opens: "dropdown" slides down over the editor, "panel" sits below it.
	Mode string `json:"mode" toml:"mode" comment:"\"dropdown\" (slides down over the editor) or \"panel\" (below the editor)"`
	// Shell is the program (and arguments) to run; "" = the login shell ($SHELL).
	Shell string `json:"shell" toml:"shell" comment:"\"\" = your login shell ($SHELL)"`
	// FontFamily is the terminal's own font (an installed family); "" = the system monospace font.
	FontFamily string `json:"fontFamily" toml:"font_family" comment:"An installed font; \"\" = the system's monospace font"`
	// FontSize is 8–32, the terminal's own (zooming the editor doesn't change it).
	FontSize int `json:"fontSize" toml:"font_size" comment:"8 to 32"`
	// ColorTheme is "editor" (the editor's colours) or a terminal palette id.
	ColorTheme   string `json:"colorTheme" toml:"color_theme" comment:"\"editor\" matches the editor, or a palette: one-dark, dracula, solarized-dark, solarized-light, gruvbox-dark, nord, tokyo-night, github-light"`
	CursorStyle  string `json:"cursorStyle" toml:"cursor_style" comment:"\"block\", \"bar\" or \"underline\""`
	CursorBlink  bool   `json:"cursorBlink" toml:"cursor_blink"`
	CopyOnSelect bool   `json:"copyOnSelect" toml:"copy_on_select"`
	// Scrollback is how many lines each terminal keeps.
	Scrollback int `json:"scrollback" toml:"scrollback" comment:"lines kept per terminal, 500 to 100000"`
}

// LimitSettings hold run limits.
type LimitSettings struct {
	MemoryLimitMB int `json:"memoryLimitMB" toml:"memory_limit_mb" comment:"16 or more"`                 // >= 16
	OutputLimitMB int `json:"outputLimitMB" toml:"output_limit_mb" comment:"stdout and stderr together"` // >= 1
}

// State is UI/session state (GET /state).
type State struct {
	LastFolder string `json:"lastFolder" toml:"last_folder"` // "" = temporary files
	// RecentFolders are opened folders, most recent first.
	RecentFolders []string `json:"recentFolders" toml:"recent_folders"`
	// LanguageOverrides maps an absolute file path to a language id.
	LanguageOverrides map[string]string `json:"languageOverrides" toml:"language_overrides"`
	ExplorerWidth     int               `json:"explorerWidth" toml:"explorer_width"`
	IOPanelWidth      int               `json:"ioPanelWidth" toml:"io_panel_width"`
	StdinHeight       int               `json:"stdinHeight" toml:"stdin_height"`
	IOPanelCollapsed  bool              `json:"ioPanelCollapsed" toml:"io_panel_collapsed"` // right panel folded to a rail
	StdinCollapsed    bool              `json:"stdinCollapsed" toml:"stdin_collapsed"`
	OutputCollapsed   bool              `json:"outputCollapsed" toml:"output_collapsed"`
	// IOMode is the right panel's tab: "io" (STDIN up front, read-only output) or
	// "console" (type input while the program runs). "" means the default ("io").
	IOMode string `json:"ioMode" toml:"io_mode"`
	// TestCases switches the I/O tab from one STDIN box to per-file test cases.
	TestCases bool `json:"testCases" toml:"test_cases"`
	// Timer is the top bar's stopwatch or countdown.
	Timer Timer `json:"timer" toml:"timer"`
	// Terminal is the terminal's layout: open or not, size, tabs and splits.
	Terminal TerminalLayout `json:"terminal" toml:"terminal"`
}

// TerminalLayout is where the terminal is and what's in it.
type TerminalLayout struct {
	Open      bool `json:"open" toml:"open"`
	Maximized bool `json:"maximized" toml:"maximized"`
	// DropdownHeight is the drop-down's height in percent of the window (10–95).
	DropdownHeight int `json:"dropdownHeight" toml:"dropdown_height"`
	// PanelHeight is the bottom panel's height in pixels.
	PanelHeight int           `json:"panelHeight" toml:"panel_height"`
	Tabs        []TerminalTab `json:"tabs" toml:"tabs"`
	Active      int           `json:"active" toml:"active"` // index into Tabs
}

// TerminalTab is one tab: a pane, or panes split side by side or stacked.
type TerminalTab struct {
	// Name is the name the user gave the tab; "" = named after what runs in it.
	Name string       `json:"name,omitempty" toml:"name,omitempty"`
	Root TerminalPane `json:"root" toml:"root"`
	// Focused is the session of the pane last focused.
	Focused string `json:"focused" toml:"focused"`
}

// TerminalPane is a terminal (Session set) or a split of panes (Split set).
type TerminalPane struct {
	// Session is the terminal's id; a pane whose terminal is gone (milli restarted) gets a
	// new one, started in Cwd.
	Session string `json:"session,omitempty" toml:"session,omitempty"`
	Cwd     string `json:"cwd,omitempty" toml:"cwd,omitempty"`
	// Split is "row" (side by side) or "column" (stacked).
	Split    string         `json:"split,omitempty" toml:"split,omitempty"`
	Sizes    []float64      `json:"sizes,omitempty" toml:"sizes,omitempty"` // fractions, one per child
	Children []TerminalPane `json:"children,omitempty" toml:"children,omitempty"`
}

// Timer is the top bar's stopwatch or countdown. It keeps when it was started, not a
// running count, so it carries on across reloads and restarts. Times are milliseconds.
type Timer struct {
	Mode string `json:"mode" toml:"mode"` // "stopwatch" or "countdown"
	// Duration is the countdown's length.
	Duration int64 `json:"duration" toml:"duration"`
	// Elapsed is the time counted before StartedAt (kept while paused).
	Elapsed int64 `json:"elapsed" toml:"elapsed"`
	// StartedAt is when it was last started (Unix milliseconds); 0 while stopped.
	StartedAt int64 `json:"startedAt" toml:"started_at"`
}

// StatePatch is the body of PATCH /state. Nil fields are left unchanged.
// In LanguageOverrides an empty string value removes that override (reset to auto).
type StatePatch struct {
	LanguageOverrides map[string]string `json:"languageOverrides,omitempty"`
	ExplorerWidth     *int              `json:"explorerWidth,omitempty"`
	IOPanelWidth      *int              `json:"ioPanelWidth,omitempty"`
	StdinHeight       *int              `json:"stdinHeight,omitempty"`
	IOPanelCollapsed  *bool             `json:"ioPanelCollapsed,omitempty"`
	StdinCollapsed    *bool             `json:"stdinCollapsed,omitempty"`
	OutputCollapsed   *bool             `json:"outputCollapsed,omitempty"`
	IOMode            *string           `json:"ioMode,omitempty"`
	TestCases         *bool             `json:"testCases,omitempty"`
	Timer             *Timer            `json:"timer,omitempty"`
	Terminal          *TerminalLayout   `json:"terminal,omitempty"`
}

// GitStatus is the open folder's changes since the last commit (GET /git/status, and the
// "git" page event).
type GitStatus struct {
	// Repo is true when the open folder is in a git repository (and changes are shown).
	Repo bool `json:"repo"`
	// Files maps changed paths (relative to the open folder, "/"-separated) to a code:
	// "M" modified, "A" added, "D" deleted, "R" renamed, "U" untracked (new, not in git),
	// "C" conflicted. A folder that's new as a whole is listed with a trailing "/".
	Files map[string]string `json:"files"`
}

// GitOriginal is a file as it is in the last commit (GET /git/original).
type GitOriginal struct {
	// Exists is false for a file that isn't in the last commit (new).
	Exists   bool   `json:"exists"`
	Content  string `json:"content"`
	Binary   bool   `json:"binary"`
	TooLarge bool   `json:"tooLarge"`
}

// TerminalInfo describes a running terminal (GET /terminals).
type TerminalInfo struct {
	ID string `json:"id"`
	// Title is what runs in it now ("zsh", "vim"); Cwd its shell's folder.
	Title string `json:"title"`
	Cwd   string `json:"cwd"`
}

// TerminalList is GET /terminals: the running terminals, and whether they can be used.
type TerminalList struct {
	Terminals []TerminalInfo `json:"terminals"`
	// Disabled says why terminals can't be used ("" = they can).
	Disabled string `json:"disabled"`
}

// NewTerminalRequest is the body of POST /terminals.
type NewTerminalRequest struct {
	// Cwd is where the shell starts: absolute, or relative to the open folder ("" = the
	// open folder). A folder that doesn't exist falls back to the open folder.
	Cwd  string `json:"cwd"`
	Cols int    `json:"cols"`
	Rows int    `json:"rows"`
}

// Font is an installed font family (GET /fonts).
type Font struct {
	Family    string `json:"family"`
	Monospace bool   `json:"monospace"`
}

// FontList is returned by GET /fonts?refresh=1 (refresh rescans the font folders).
type FontList struct {
	Fonts []Font `json:"fonts"`
}

// RunRequest is the body of POST /run and POST /run/stream.
type RunRequest struct {
	FileName string `json:"fileName"` // base name only, e.g. "main.cpp"
	Language string `json:"language"` // language id; "" means detect from the extension
	Content  string `json:"content"`
	Stdin    string `json:"stdin"`
	// Interactive keeps the program's stdin open after Stdin, so more input can be sent
	// with POST /run/{id}/stdin while it runs (stream endpoint only).
	Interactive bool `json:"interactive"`
	// Path is the file's workspace-relative path and Client the browser tab's id; both are
	// shown in the list of running programs. A tab can run MaxRunsPerClient programs at once.
	Path   string `json:"path,omitempty"`
	Client string `json:"client,omitempty"`
	// Cases runs the program once per input (compiled once), instead of once with Stdin.
	// Stream endpoint only; not with Interactive. At most MaxTestCases, each input at most
	// MaxTestCaseBytes.
	Cases []string `json:"cases,omitempty"`
}

// Test case limits (per source file).
const (
	MaxTestCases     = 50
	MaxTestCaseBytes = 500 * 1024 // input + expected output of one case
)

// TestCase is one input and its (optional) expected output.
type TestCase struct {
	ID       string `json:"id"` // chosen by the client, stable across edits
	Input    string `json:"input"`
	Expected string `json:"expected"`
}

// TestCases is the body of PUT /cases and the response of GET /cases?path=…
// (Path is workspace-relative).
type TestCases struct {
	Path  string     `json:"path"`
	Cases []TestCase `json:"cases"`
}

// Run stream event types (POST /run/stream answers with one JSON event per line).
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

// RunEvent is one line of the POST /run/stream response.
type RunEvent struct {
	Type   string     `json:"type"`
	ID     string     `json:"id,omitempty"`
	Phase  string     `json:"phase,omitempty"`
	Stream string     `json:"stream,omitempty"`
	Data   string     `json:"data,omitempty"`
	Result *RunResult `json:"result,omitempty"`
	Case   *int       `json:"case,omitempty"` // test case index (test case runs)
}

// SystemStats is one sample of the machine milli runs on (GET /system and the events of
// GET /system/events).
type SystemStats struct {
	Time   int64        `json:"time"` // Unix milliseconds
	CPU    CPUStats     `json:"cpu"`
	Memory MemoryStats  `json:"memory"`
	Folder *FolderStats `json:"folder"` // nil until first measured
}

// CPUStats is the machine's CPU use since the previous sample.
type CPUStats struct {
	Percent float64  `json:"percent"` // 0–100, all cores together
	Cores   int      `json:"cores"`   // logical cores
	Load1   *float64 `json:"load1"`   // 1-minute load average
}

// MemoryStats is the machine's memory (bytes). Used = Total - Available.
type MemoryStats struct {
	Total     uint64  `json:"total"`
	Used      uint64  `json:"used"`
	Available uint64  `json:"available"`
	Percent   float64 `json:"percent"`
}

// FolderStats is the size of the open folder: its files added up.
type FolderStats struct {
	Path  string `json:"path"`
	Bytes uint64 `json:"bytes"`
	Files int    `json:"files"`
	// Partial: the folder was too big to measure in time; Bytes and Files are a lower bound.
	Partial bool `json:"partial"`
}

// RunList is the response of GET /runs and each event of GET /runs/events: every streamed
// run in progress on this server, from every browser tab.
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
	MemoryLimitBytes int64   `json:"memoryLimitBytes"` // 0 while compiling (no limit)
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
	StatusOutputLimitExceeded = "output_limit_exceeded"
	StatusToolchainMissing    = "toolchain_missing"
	StatusInvalidRequest      = "invalid_request"
	StatusInternalError       = "internal_error"
)

// RunResult is the response of POST /run (always HTTP 200 unless auth/transport fails).
type RunResult struct {
	Status        string `json:"status"`
	CompileOutput string `json:"compileOutput"`
	Stdout        string `json:"stdout"`
	Stderr        string `json:"stderr"`
	ExitCode      *int   `json:"exitCode"`
	CompileTimeMs *int64 `json:"compileTimeMs"`
	RunTimeMs     *int64 `json:"runTimeMs"`
	// PeakMemoryBytes is the most memory the program held at once; nil when not known
	// (the program was stopped or killed, or didn't get to run).
	PeakMemoryBytes *int64 `json:"peakMemoryBytes"`
	// PeakMemoryAtMost means the program used PeakMemoryBytes or less (it used less than
	// the few MB that can be measured).
	PeakMemoryAtMost bool   `json:"peakMemoryAtMost"`
	Truncated        bool   `json:"truncated"`
	Message          string `json:"message"`
}

// Workspace is returned by GET/PUT /workspace.
type Workspace struct {
	Root string `json:"root"` // absolute path of the open folder
	Name string `json:"name"` // base name of the root, for display
	Sep  string `json:"sep"`  // OS path separator ("/" or "\\"), for building absolute keys
	// Temporary: no folder is chosen; files live in a private temporary folder that is
	// deleted when milli stops.
	Temporary bool `json:"temporary"`
	// Prompt: milli started without a folder (none was opened before, or it is gone) and
	// the user hasn't chosen yet; the UI asks where to save files.
	Prompt bool `json:"prompt"`
	// Missing is the last opened folder when it couldn't be found at startup ("" otherwise).
	Missing string `json:"missing"`
	// Home is the user's home folder, to show paths as "~/...".
	Home string `json:"home"`
	// Recent lists recently opened folders that still exist, most recent first (not the open one).
	Recent []string `json:"recent"`
}

// OpenWorkspaceRequest is the body of PUT /workspace: open a folder (Path, absolute) or
// switch to temporary files (Temporary, with no Path).
type OpenWorkspaceRequest struct {
	Path      string `json:"path,omitempty"`
	Temporary bool   `json:"temporary,omitempty"`
}

// MoveWorkspaceRequest is the body of POST /workspace/move: move the temporary files into
// a folder (absolute Path) and open it. Files that exist there are only replaced with
// Overwrite; otherwise the request fails with already_exists and ErrorDetail.Paths.
type MoveWorkspaceRequest struct {
	Path      string `json:"path"`
	Overwrite bool   `json:"overwrite,omitempty"`
}

// MakeFolderRequest is the body of POST /browse/folder (the folder picker's New Folder).
type MakeFolderRequest struct {
	Parent string `json:"parent"` // absolute
	Name   string `json:"name"`
}

// MakeFolderResult is returned by POST /browse/folder.
type MakeFolderResult struct {
	Path string `json:"path"` // absolute
}

// RevealRequest is the body of POST /fs/reveal: show a workspace path ("" = the folder)
// in the OS file manager.
type RevealRequest struct {
	Path string `json:"path"`
}

// BrowseResult is returned by GET /browse?path= (absolute path; "" = home dir).
type BrowseResult struct {
	Path    string        `json:"path"`   // absolute, cleaned
	Parent  string        `json:"parent"` // absolute; "" at a filesystem root
	Entries []BrowseEntry `json:"entries"`
}

// BrowseEntry is a directory in a BrowseResult.
type BrowseEntry struct {
	Name string `json:"name"`
	Path string `json:"path"` // absolute
}

// FileList is the response of GET /fs/files: every file in the open folder, for quick open.
type FileList struct {
	Files     []string `json:"files"`     // workspace-relative, "/"-separated, sorted
	Truncated bool     `json:"truncated"` // the folder is too big to list fully
}

// TreeResult is returned by GET /fs/tree?path= (relative; "" = root). One level only.
type TreeResult struct {
	Path    string      `json:"path"`
	Entries []TreeEntry `json:"entries"` // directories first, then files; each group sorted by name
}

// TreeEntry is a file or directory in a TreeResult.
type TreeEntry struct {
	Name string `json:"name"`
	Path string `json:"path"` // relative to the root, always "/"-separated
	Type string `json:"type"` // "file" | "dir"
}

// FileContent is returned by GET /fs/file?path=.
type FileContent struct {
	Path    string `json:"path"`
	Content string `json:"content"`
	Version string `json:"version"`
}

// SaveFileRequest is the body of PUT /fs/file. Empty BaseVersion skips the conflict check.
type SaveFileRequest struct {
	Path        string `json:"path"`
	Content     string `json:"content"`
	BaseVersion string `json:"baseVersion"`
}

// FileVersion is returned by PUT /fs/file and POST /fs/file.
type FileVersion struct {
	Path    string `json:"path"`
	Version string `json:"version"`
}

// PathRequest is the body of POST /fs/file and POST /fs/dir.
type PathRequest struct {
	Path string `json:"path"`
}

// DuplicateRequest is the body of POST /fs/duplicate; the response carries the copy's path.
type DuplicateRequest struct {
	Path string `json:"path"`
}

// RenameRequest is the body of POST /fs/rename.
type RenameRequest struct {
	From string `json:"from"`
	To   string `json:"to"`
}

// Event types sent over GET /fs/events (SSE, each as `data: <json>\n\n`).
const (
	EventCreated = "created"
	EventChanged = "changed"
	EventDeleted = "deleted"
	EventRenamed = "renamed"
)

// FSEvent is one workspace change notification. Paths are relative and "/"-separated.
// A rename is delivered as "deleted" for the old path followed by "created" for the new one
// (fsnotify cannot pair them reliably); "renamed" is reserved for when both are known.
type FSEvent struct {
	Type    string `json:"type"`
	Path    string `json:"path"`
	OldPath string `json:"oldPath,omitempty"`
}
