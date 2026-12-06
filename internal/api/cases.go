package api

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
