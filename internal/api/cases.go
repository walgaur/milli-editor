package api

// Test case limits (per source file).
const (
	MaxTestCases = 50
	// MaxRunInputs is how many inputs one run may have: a file's cases and its STDIN text.
	MaxRunInputs = MaxTestCases + 1
	// MaxTestBytes is the largest test: a case's input, or its expected output, or a
	// file's STDIN text.
	MaxTestBytes = 16 << 10
)

// TestCase is one input, its (optional) expected output, and an (optional) note on what
// it checks. The note is never given to the program.
type TestCase struct {
	ID       string `json:"id"` // chosen by the client, stable across edits
	Input    string `json:"input"`
	Expected string `json:"expected"`
	Note     string `json:"note,omitempty"`
}

// TestCases is the response of GET /cases?path=… and the body of PUT /cases (Path is
// workspace-relative).
type TestCases struct {
	Path  string     `json:"path"`
	Cases []TestCase `json:"cases"`
	// Version identifies the saved cases by what they say ("" = none). GET returns it; PUT
	// sends the version its edits started from, and is refused (409 conflict) when the
	// saved cases changed meanwhile, e.g. edited outside Milli or by a git pull.
	Version string `json:"version"`
	// File is where they're kept, relative to the open folder (".milli/tests/a.cpp.toml"),
	// or "" in Milli's data folder (the temporary files).
	File string `json:"file,omitempty"`
}

// SavedTestCases is the response of PUT /cases: the version of what was saved.
type SavedTestCases struct {
	Version string `json:"version"`
}

// OrphanCases is the response of GET /cases/orphans: saved test cases whose file is gone
// (renamed, moved or deleted outside Milli).
type OrphanCases struct {
	Files []OrphanFile `json:"files"`
}

// OrphanFile is one file's orphaned test cases.
type OrphanFile struct {
	Path  string `json:"path"` // where the file was, relative to the open folder
	Cases int    `json:"cases"`
	// Unreadable says why its test case file can't be read ("" if it can).
	Unreadable string `json:"unreadable,omitempty"`
}

// AttachTestCases is the body of POST /cases/attach: the test cases of From (a file
// that's gone) are added to those of To (a file), and removed from From.
type AttachTestCases struct {
	From string `json:"from"`
	To   string `json:"to"`
}
