package api

// State is what Milli remembers between sessions: GET and PATCH /state. It's kept in the
// state folder (~/.local/state/milli): state.toml, and a file per folder (folders/) for the
// folders' parts (RecentFiles, ExpandedFolders, OpenFiles), so a change in one folder
// writes only that folder's file.
type State struct {
	LastFolder string `json:"lastFolder" toml:"last_folder"` // "" = temporary files
	// RecentFolders are opened folders, most recent first.
	RecentFolders []string `json:"recentFolders" toml:"recent_folders"`
	// RecentFiles are the files opened in each recent folder (by its path), most recent
	// first, relative to it: Quick Open lists them before anything is typed.
	RecentFiles map[string][]string `json:"recentFiles" toml:"-"`
	// ExpandedFolders are the folders shown open in Files in each recent folder (by its
	// path), relative to it: a reload, or coming back later, shows the tree as it was.
	ExpandedFolders map[string][]string `json:"expandedFolders" toml:"-"`
	// OpenFiles is what was open in each recent folder (by its path; "" for the temporary
	// files), so a reload, a restart or coming back to the folder brings it back.
	OpenFiles map[string]OpenFiles `json:"openFiles" toml:"-"`
	// LanguageOverrides maps an absolute file path to a language id.
	LanguageOverrides map[string]string `json:"languageOverrides" toml:"language_overrides"`
	// Layout is where every panel is, for small and for big windows: JSON that only the page
	// understands (web/src/dock/saved.ts). "" until it's first saved: the fields below are then
	// what an older Milli knew of it.
	Layout           string `json:"layout" toml:"layout"`
	ExplorerWidth    int    `json:"explorerWidth" toml:"explorer_width"`
	ExplorerHidden   bool   `json:"explorerHidden" toml:"explorer_hidden"` // Files hidden (Ctrl+B)
	IOPanelWidth     int    `json:"ioPanelWidth" toml:"io_panel_width"`
	StdinHeight      int    `json:"stdinHeight" toml:"stdin_height"`
	IOPanelCollapsed bool   `json:"ioPanelCollapsed" toml:"io_panel_collapsed"` // right panel folded to a rail
	StdinCollapsed   bool   `json:"stdinCollapsed" toml:"stdin_collapsed"`
	OutputCollapsed  bool   `json:"outputCollapsed" toml:"output_collapsed"`
	// IOMode is the right panel's tab: "io" (STDIN up front, read-only output) or
	// "console" (type input while the program runs). "" means the default ("io").
	IOMode string `json:"ioMode" toml:"io_mode"`
	// TestCases switches the I/O tab from one STDIN box to per-file test cases.
	TestCases bool `json:"testCases" toml:"test_cases"`
	// CasesAllShown shows every test case's pill at once (wrapped onto rows) instead of one
	// row that scrolls sideways.
	CasesAllShown bool `json:"casesAllShown" toml:"cases_all_shown"`
	// CaseHeights are the heights the test case boxes were dragged to.
	CaseHeights CaseHeights `json:"caseHeights" toml:"case_heights"`
	// CasePanel is how the case's card and its result share the Tests panel.
	CasePanel CasePanel `json:"casePanel" toml:"case_panel"`
	// Timer is the top bar's stopwatch and timer.
	Timer Timer `json:"timer" toml:"timer"`
	// Terminal is the terminal's layout: open or not, size, tabs and splits.
	Terminal TerminalLayout `json:"terminal" toml:"terminal"`
	// Board is the drawing board's drop-down: open or not.
	Board BoardLayout `json:"board" toml:"board"`
}

// OpenFiles is what's open in a folder: its files in tab order and the one shown.
type OpenFiles struct {
	Files  []OpenFile `json:"files" toml:"files"`
	Active string     `json:"active" toml:"active"` // "" = none
	// Panes is which pane shows which of them, in which order: JSON that only the page
	// understands. "" = all in one.
	Panes string `json:"panes,omitempty" toml:"panes,omitempty"`
}

// OpenFile is an open file (relative to the folder), with the test case picked in it (its
// position, 0 = the first). Its STDIN text is kept on its own (StdinTexts).
type OpenFile struct {
	Path string `json:"path" toml:"path"`
	Case int    `json:"case,omitempty" toml:"case,omitempty"`
}

// MaxLayoutBytes is how long a State.Layout or an OpenFiles.Panes may be.
const MaxLayoutBytes = 64 << 10

// MaxOpenFiles is how many open files are remembered in a folder.
const MaxOpenFiles = 100

// StdinTexts is the response of GET /stdin?folder=…: the STDIN text of each file open in a
// folder ("" = the temporary files), by its path relative to it.
type StdinTexts struct {
	Texts map[string]string `json:"texts"`
}

// SaveStdin is the body of PUT /stdin: a file's STDIN text (at most MaxTestBytes; ""
// removes it). Each file's is saved on its own, so a save stays small.
type SaveStdin struct {
	Folder string `json:"folder"` // "" = the temporary files
	Path   string `json:"path"`   // relative to Folder
	Text   string `json:"text"`
}

// BoardLayout is the drawing board's drop-down (its drawing is in the open folder,
// .milli/board.excalidraw).
type BoardLayout struct {
	Open bool `json:"open" toml:"open"`
}

// CaseHeights are the heights, in pixels, the test case card's boxes were dragged to (the
// same for every case): each still grows with its text. 0 = not dragged (its default).
type CaseHeights struct {
	Note     int `json:"note" toml:"note"`
	Input    int `json:"input" toml:"input"`
	Expected int `json:"expected" toml:"expected"`
}

// CasePanel is how the Tests panel shares its height between the case's card and its
// result (the same for every case).
type CasePanel struct {
	// CardHeight is the card's height in pixels when a result is shown below it, as its
	// handle was dragged; 0 = as tall as its boxes make it (up to most of the panel).
	CardHeight int `json:"cardHeight" toml:"card_height"`
	// CardFolded shows the card as one line (its number, note, ⋯ and Run).
	CardFolded bool `json:"cardFolded" toml:"card_folded"`
	// ResultFolded shows the result as its verdict line alone.
	ResultFolded bool `json:"resultFolded" toml:"result_folded"`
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

// Timer is the top bar's stopwatch and timer: each has its own time, and one of them runs at
// a time. It keeps when that was started, not a running count, so it carries on across
// reloads and restarts. Times are milliseconds.
type Timer struct {
	// Shown is the one the top bar shows, "stopwatch" or "timer": only it can be running.
	Shown string `json:"shown" toml:"shown"`
	// StartedAt is when it was last started (Unix milliseconds); 0 while paused.
	StartedAt int64 `json:"startedAt" toml:"started_at"`
	// Stopwatch and Timer are the times counted before StartedAt.
	Stopwatch int64 `json:"stopwatch" toml:"stopwatch"`
	Timer     int64 `json:"timer" toml:"timer"`
	// Length is what the timer counts down from.
	Length int64 `json:"length" toml:"length"`
}

// StatePatch is the body of PATCH /state. Nil fields are left unchanged.
// In LanguageOverrides an empty string value removes that override (reset to auto).
type StatePatch struct {
	LanguageOverrides map[string]string `json:"languageOverrides,omitempty"`
	// RecentFiles replaces the list of each folder given (an empty list removes it).
	RecentFiles map[string][]string `json:"recentFiles,omitempty"`
	// ExpandedFolders replaces the list of each folder given (an empty list removes it).
	ExpandedFolders map[string][]string `json:"expandedFolders,omitempty"`
	// OpenFiles replaces what's open in each folder given (no files removes it).
	OpenFiles        map[string]OpenFiles `json:"openFiles,omitempty"`
	Layout           *string              `json:"layout,omitempty"`
	ExplorerWidth    *int                 `json:"explorerWidth,omitempty"`
	ExplorerHidden   *bool                `json:"explorerHidden,omitempty"`
	IOPanelWidth     *int                 `json:"ioPanelWidth,omitempty"`
	StdinHeight      *int                 `json:"stdinHeight,omitempty"`
	IOPanelCollapsed *bool                `json:"ioPanelCollapsed,omitempty"`
	StdinCollapsed   *bool                `json:"stdinCollapsed,omitempty"`
	OutputCollapsed  *bool                `json:"outputCollapsed,omitempty"`
	IOMode           *string              `json:"ioMode,omitempty"`
	TestCases        *bool                `json:"testCases,omitempty"`
	CasesAllShown    *bool                `json:"casesAllShown,omitempty"`
	CaseHeights      *CaseHeights         `json:"caseHeights,omitempty"`
	CasePanel        *CasePanel           `json:"casePanel,omitempty"`
	Timer            *Timer               `json:"timer,omitempty"`
	Terminal         *TerminalLayout      `json:"terminal,omitempty"`
	Board            *BoardLayout         `json:"board,omitempty"`
}
