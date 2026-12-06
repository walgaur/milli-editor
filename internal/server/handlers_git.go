package server

import (
	"net/http"

	"milli/internal/api"
)

// gitStatus answers with the open folder's changes since the last commit, looked at now.
func (h *handlers) gitStatus(w http.ResponseWriter, _ *http.Request) {
	if h.cfg.Git == nil {
		writeJSON(w, http.StatusOK, api.GitStatus{Files: map[string]string{}})
		return
	}
	writeJSON(w, http.StatusOK, h.cfg.Git.Refresh())
}

// gitOriginal answers with a file (?path=, relative to the open folder) as it is in the
// last commit.
func (h *handlers) gitOriginal(w http.ResponseWriter, r *http.Request) {
	out := api.GitOriginal{}
	if h.cfg.Git != nil {
		o, err := h.cfg.Git.Original(r.Context(), r.URL.Query().Get("path"))
		if err != nil {
			writeErr(w, err) // a bad path is a 400 (see writeErr), a git failure a 500
			return
		}
		out = api.GitOriginal{Exists: o.Exists, Content: string(o.Content), Binary: o.Binary, TooLarge: o.TooLarge}
	}
	writeJSON(w, http.StatusOK, out)
}
