package server

import (
	"errors"
	"net/http"

	"milli/internal/api"
	"milli/internal/auth"
	"milli/internal/git"
	"milli/internal/runner"
	"milli/internal/settings"
	"milli/internal/terminal"
	"milli/internal/testcases"
	"milli/internal/workspace"
)

// errorCodes maps the services' errors to an HTTP status and an API error code; the first
// match wins. Any other error is a 500.
var errorCodes = []struct {
	errs   []error
	status int
	code   api.ErrorCode
}{
	{[]error{errBadRequest, settings.ErrInvalid, workspace.ErrNotTemporary, workspace.ErrNoFolder, workspace.ErrNotDir, workspace.ErrIsDir,
		testcases.ErrTooMany, testcases.ErrBadID, terminal.ErrEnded}, http.StatusBadRequest, api.CodeBadRequest},
	{[]error{workspace.ErrInvalidPath, git.ErrInvalidPath}, http.StatusBadRequest, api.CodeInvalidPath},
	{[]error{errTooLarge, runner.ErrStdinFull}, http.StatusRequestEntityTooLarge, api.CodeBadRequest},
	{[]error{workspace.ErrNotFound, errNoStream}, http.StatusNotFound, api.CodeNotFound},
	{[]error{runner.ErrRunNotFound}, http.StatusNotFound, api.CodeRunNotFound},
	{[]error{workspace.ErrConflict, settings.ErrChanged, testcases.ErrChanged}, http.StatusConflict, api.CodeConflict},
	{[]error{workspace.ErrExists}, http.StatusConflict, api.CodeExists},
	{[]error{runner.ErrStdinClosed}, http.StatusConflict, api.CodeStdinClosed},
	{[]error{workspace.ErrBinary}, http.StatusUnprocessableEntity, api.CodeBinaryFile},
	{[]error{workspace.ErrReadOnly}, http.StatusUnprocessableEntity, api.CodeReadOnly},
	{[]error{workspace.ErrNotAFile, settings.ErrNotSaved}, http.StatusUnprocessableEntity, api.CodeBadRequest},
	{[]error{workspace.ErrTooLarge}, http.StatusUnprocessableEntity, api.CodeFileTooLarge},
	{[]error{testcases.ErrTooLarge, settings.ErrStdinTooLarge}, http.StatusRequestEntityTooLarge, api.CodeCaseTooLarge},
	{[]error{testcases.ErrUnreadable}, http.StatusUnprocessableEntity, api.CodeCasesUnreadable},
	{[]error{runner.ErrTooManyClientRuns, runner.ErrTooManyRuns}, http.StatusTooManyRequests, api.CodeTooManyRuns},
	{[]error{terminal.ErrTooMany}, http.StatusTooManyRequests, api.CodeTooMany},
	{[]error{auth.ErrWrongSignIn}, http.StatusUnauthorized, api.CodeWrongSignIn},
	{[]error{auth.ErrTicketExpired}, http.StatusUnauthorized, api.CodeSignInExpired},
	{[]error{auth.ErrNotSetUp}, http.StatusServiceUnavailable, api.CodeNotSetUp},
}

// apiError is an answer of its own: its status, code and message (for those the services'
// errors don't cover).
type apiError struct {
	status int
	code   api.ErrorCode
	msg    string
}

func (e *apiError) Error() string { return e.msg }

// errOpenElsewhere: the page asking doesn't have the editor.
var errOpenElsewhere = &apiError{http.StatusConflict, api.CodeOpenElsewhere, openElsewhere}

// forbidden refuses a request, saying why.
func forbidden(why string) error { return &apiError{http.StatusForbidden, api.CodeForbidden, why} }

// writeErr answers with a service error: its status and code (see errorCodes), and its
// message. Moving temporary files onto existing ones also lists them, and a test case
// file that can't be read is named (the page offers to open it).
func writeErr(w http.ResponseWriter, err error) {
	if e, ok := errors.AsType[*apiError](err); ok {
		writeError(w, e.status, e.code, e.msg)
		return
	}
	if conflict, ok := errors.AsType[*workspace.MoveConflictError](err); ok {
		writeJSON(w, http.StatusConflict, api.ErrorBody{Error: api.ErrorDetail{
			Code: api.CodeExists, Message: conflict.Error(), Paths: conflict.Paths,
		}})
		return
	}
	if bad, ok := errors.AsType[*testcases.UnreadableError](err); ok {
		writeJSON(w, http.StatusUnprocessableEntity, api.ErrorBody{Error: api.ErrorDetail{
			Code: api.CodeCasesUnreadable, Message: bad.Error(), Paths: []string{bad.File},
		}})
		return
	}
	for _, e := range errorCodes {
		for _, target := range e.errs {
			if errors.Is(err, target) {
				writeError(w, e.status, e.code, err.Error())
				return
			}
		}
	}
	writeError(w, http.StatusInternalServerError, api.CodeInternal, err.Error())
}
