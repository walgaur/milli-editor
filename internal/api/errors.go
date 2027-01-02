package api

// ErrorBody is the body of every error response: { "error": { "code", "message" } }.
type ErrorBody struct {
	Error ErrorDetail `json:"error"`
}

// ErrorDetail carries a machine-readable code and a human-readable message.
type ErrorDetail struct {
	Code    ErrorCode `json:"code"`
	Message string    `json:"message"`
	// Paths lists the affected files where relevant: POST /workspace/move conflicts, and
	// the test case file that can't be read (cases_unreadable).
	Paths []string `json:"paths,omitempty"`
}

// ErrorCode says what went wrong, for the page to act on.
type ErrorCode string

// Error codes used across the API.
const (
	CodeBadRequest       ErrorCode = "bad_request"
	CodeForbidden        ErrorCode = "forbidden"
	CodeNotFound         ErrorCode = "not_found"
	CodeMethodNotAllowed ErrorCode = "method_not_allowed" // the path exists, not with this method; Allow lists those it takes (405)
	CodeUpgradeRequired  ErrorCode = "upgrade_required"   // a terminal connection that isn't a WebSocket (426)
	CodeConflict         ErrorCode = "conflict"           // a file (or settings.toml) changed on disk since it was read (409)
	CodeExists           ErrorCode = "already_exists"     // create/rename target exists (409)
	CodeRunNotFound      ErrorCode = "run_not_found"      // input for, or a stop of, a run that ended or never existed (404)
	CodeStdinClosed      ErrorCode = "stdin_closed"       // stdin was already closed (EOF sent) (409)
	CodeBinaryFile       ErrorCode = "binary_file"        // file is not text (422)
	CodeReadOnly         ErrorCode = "read_only"          // the file may not be written to: it isn't saved (422)
	CodeFileTooLarge     ErrorCode = "file_too_large"     // file exceeds 5 MB (422)
	CodeCaseTooLarge     ErrorCode = "case_too_large"     // a test or STDIN text exceeds MaxTestBytes (413)
	CodeCasesUnreadable  ErrorCode = "cases_unreadable"   // a file's test case file can't be read: a typo, a merge conflict (422)
	CodeTooManyRuns      ErrorCode = "too_many_runs"      // too many programs running (in the tab or in total) (429)
	CodeTooMany          ErrorCode = "too_many"           // too many of something else, e.g. terminals (429)
	CodeInvalidPath      ErrorCode = "invalid_path"       // absolute, "..", or escapes the root (400)
	CodeOpenElsewhere    ErrorCode = "open_elsewhere"     // the editor is open in another tab, browser or device (409)
	CodeSignIn           ErrorCode = "sign_in"            // sign in first (401)
	CodeWrongSignIn      ErrorCode = "wrong_sign_in"      // wrong password (401)
	CodeNotSetUp         ErrorCode = "not_set_up"         // `milli setup` hasn't run (503)
	CodeSignInExpired    ErrorCode = "sign_in_expired"    // "open it here?" was answered too late: sign in again (401)
	CodeInternal         ErrorCode = "internal_error"
)
