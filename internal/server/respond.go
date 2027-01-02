package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"

	"milli/internal/api"
)

// Request body limits.
const (
	// bodyReadTimeout is how long reading a request's body may take: a large file over a
	// slow line fits; a connection kept open by sending a body byte by byte doesn't.
	bodyReadTimeout = 2 * time.Minute

	maxSmallBody = 1 << 20  // settings, state, paths, terminal and editor requests
	maxLargeBody = 16 << 20 // a file's content
	// maxRunBody fits a file plus the largest set of inputs (escaped).
	maxRunBody = maxLargeBody + api.MaxRunInputs*4*api.MaxTestBytes
)

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, code api.ErrorCode, msg string) {
	writeJSON(w, status, api.ErrorBody{Error: api.ErrorDetail{Code: code, Message: msg}})
}

var errBadRequest = errors.New("bad request")

// badRequest wraps an error as a 400.
func badRequest(err error) error { return fmt.Errorf("%w: %w", errBadRequest, err) }

// errTooLarge is a request body over its limit (413).
var errTooLarge = errors.New("the request is too large")

// decode reads a JSON body into v: at most limit bytes, one JSON value, no unknown fields.
func decode(w http.ResponseWriter, r *http.Request, limit int64, v any) error {
	// A body sent very slowly would hold the connection for ever: it has bodyReadTimeout.
	// (Not on the whole server: terminals and the event stream stay open for hours.)
	rc := http.NewResponseController(w)
	if rc.SetReadDeadline(time.Now().Add(bodyReadTimeout)) == nil {
		defer func() { _ = rc.SetReadDeadline(time.Time{}) }()
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
	dec.DisallowUnknownFields()
	err := dec.Decode(v)
	if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
		return errTooLarge
	}
	if err != nil {
		return badRequest(fmt.Errorf("invalid JSON body: %w", err))
	}
	if dec.More() {
		return badRequest(errors.New("invalid JSON body: more than one value"))
	}
	return nil
}

// The handlers are mostly "decode, call a service, answer": these do it.

// answer handles a request with fn and answers with its result as JSON.
func answer[Out any](fn func(r *http.Request) (Out, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		out, err := fn(r)
		if err != nil {
			writeErr(w, err)
			return
		}
		writeJSON(w, http.StatusOK, out)
	}
}

// withBody decodes a JSON body of up to limit bytes, handles it with fn, and answers
// with fn's result and status (204 and no body when fn returns a nil result).
func withBody[In any](limit int64, fn func(r *http.Request, in In) (status int, out any, err error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var in In
		if err := decode(w, r, limit, &in); err != nil {
			writeErr(w, err)
			return
		}
		status, out, err := fn(r, in)
		switch {
		case err != nil:
			writeErr(w, err)
		case out == nil:
			w.WriteHeader(http.StatusNoContent)
		default:
			writeJSON(w, status, out)
		}
	}
}
