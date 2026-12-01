package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"milli/internal/api"
	"milli/internal/runner"
	"milli/internal/settings"
	"milli/internal/testcases"
	"milli/internal/workspace"
)

const (
	maxSmallBody = 1 << 20  // settings, state, paths
	maxLargeBody = 16 << 20 // file content, run requests
	// maxRunBody fits a file plus the largest set of test cases.
	maxRunBody = maxLargeBody + api.MaxTestCases*api.MaxTestCaseBytes
)

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, code, msg string) {
	writeJSON(w, status, api.ErrorBody{Error: api.ErrorDetail{Code: code, Message: msg}})
}

// errBadRequest marks client errors from decoding or validation.
var errBadRequest = errors.New("bad request")

// badRequest wraps an error as a 400.
func badRequest(err error) error { return fmt.Errorf("%w: %w", errBadRequest, err) }

// writeErr maps a service error to an HTTP status and API error code.
func writeErr(w http.ResponseWriter, err error) {
	if conflict, ok := errors.AsType[*workspace.MoveConflictError](err); ok {
		writeJSON(w, http.StatusConflict, api.ErrorBody{Error: api.ErrorDetail{
			Code: api.CodeExists, Message: conflict.Error(), Paths: conflict.Paths,
		}})
		return
	}
	status, code := http.StatusInternalServerError, api.CodeInternal
	switch {
	case errors.Is(err, workspace.ErrNotTemporary):
		status, code = http.StatusBadRequest, api.CodeBadRequest
	case errors.Is(err, errBadRequest), errors.Is(err, settings.ErrInvalid):
		status, code = http.StatusBadRequest, api.CodeBadRequest
	case errors.Is(err, workspace.ErrInvalidPath):
		status, code = http.StatusBadRequest, api.CodeInvalidPath
	case errors.Is(err, workspace.ErrNotFound):
		status, code = http.StatusNotFound, api.CodeNotFound
	case errors.Is(err, workspace.ErrConflict):
		status, code = http.StatusConflict, api.CodeConflict
	case errors.Is(err, workspace.ErrExists):
		status, code = http.StatusConflict, api.CodeExists
	case errors.Is(err, workspace.ErrBinary):
		status, code = http.StatusUnprocessableEntity, api.CodeBinaryFile
	case errors.Is(err, workspace.ErrTooLarge):
		status, code = http.StatusUnprocessableEntity, api.CodeFileTooLarge
	case errors.Is(err, workspace.ErrNotDir), errors.Is(err, workspace.ErrIsDir):
		status, code = http.StatusBadRequest, api.CodeBadRequest
	case errors.Is(err, runner.ErrRunNotFound):
		status, code = http.StatusNotFound, api.CodeRunNotFound
	case errors.Is(err, runner.ErrStdinClosed):
		status, code = http.StatusConflict, api.CodeStdinClosed
	case errors.Is(err, testcases.ErrTooLarge):
		status, code = http.StatusRequestEntityTooLarge, api.CodeCaseTooLarge
	case errors.Is(err, testcases.ErrTooMany), errors.Is(err, testcases.ErrBadID):
		status, code = http.StatusBadRequest, api.CodeBadRequest
	case errors.Is(err, runner.ErrTooManyClientRuns), errors.Is(err, runner.ErrTooManyRuns):
		status, code = http.StatusTooManyRequests, api.CodeTooManyRuns
	case errors.Is(err, runner.ErrStdinFull):
		status, code = http.StatusRequestEntityTooLarge, api.CodeBadRequest
	}
	writeError(w, status, code, err.Error())
}

// decode reads a JSON body into v with a size limit, rejecting unknown fields.
func decode(w http.ResponseWriter, r *http.Request, limit int64, v any) error {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return badRequest(fmt.Errorf("invalid JSON body: %w", err))
	}
	return nil
}
