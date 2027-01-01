package api

// ErrorBody is the body of every error response: { "error": { "code", "message" } }.
type ErrorBody struct {
	Error ErrorDetail `json:"error"`
}

// ErrorDetail carries a machine-readable code and a human-readable message.
type ErrorDetail struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	// Paths lists the affected files where relevant: POST /workspace/move conflicts, and
	// the test case file that can't be read (cases_unreadable).
	Paths []string `json:"paths,omitempty"`
}

// Error codes used across the API.
const (
	CodeBadRequest      = "bad_request"
	CodeForbidden       = "forbidden"
	CodeNotFound        = "not_found"
	CodeMethod          = "method_not_allowed" // the path exists, not with this method; Allow lists those it takes (405)
	CodeUpgrade         = "upgrade_required"   // a terminal connection that isn't a WebSocket (426)
	CodeConflict        = "conflict"           // a file (or settings.toml) changed on disk since it was read (409)
	CodeExists          = "already_exists"     // create/rename target exists (409)
	CodeRunNotFound     = "run_not_found"      // input for, or a stop of, a run that ended or never existed (404)
	CodeStdinClosed     = "stdin_closed"       // stdin was already closed (EOF sent) (409)
	CodeBinaryFile      = "binary_file"        // file is not text (422)
	CodeReadOnly        = "read_only"          // the file may not be written to: it isn't saved (422)
	CodeFileTooLarge    = "file_too_large"     // file exceeds 5 MB (422)
	CodeCaseTooLarge    = "case_too_large"     // a test or STDIN text exceeds MaxTestBytes (413)
	CodeCasesUnreadable = "cases_unreadable"   // a file's test case file can't be read: a typo, a merge conflict (422)
	CodeTooManyRuns     = "too_many_runs"      // too many programs running (in the tab or in total) (429)
	CodeTooMany         = "too_many"           // too many of something else, e.g. terminals (429)
	CodeInvalidPath     = "invalid_path"       // absolute, "..", or escapes the root (400)
	CodeOpenElsewhere   = "open_elsewhere"     // the editor is open in another tab, browser or device (409)
	CodeSignIn          = "sign_in"            // sign in first (401)
	CodeWrongSignIn     = "wrong_sign_in"      // wrong password (401)
	CodeNotSetUp        = "not_set_up"         // `milli setup` hasn't run (503)
	CodeSignInExpired   = "sign_in_expired"    // "open it here?" was answered too late: sign in again (401)
	CodeInternal        = "internal_error"
)
