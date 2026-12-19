package server

import (
	"net/http"

	"milli/internal/api"
)

// gitStatus answers with the open folder's changes since the last commit, looked at now.
func (s *Server) gitStatus(*http.Request) (api.GitStatus, error) {
	if s.cfg.Git == nil {
		return api.GitStatus{Files: map[string]string{}}, nil
	}
	return s.cfg.Git.Refresh(), nil
}

// gitOriginal answers with a file (?path=, relative to the open folder) as it is in the
// last commit.
func (s *Server) gitOriginal(r *http.Request) (api.GitOriginal, error) {
	if s.cfg.Git == nil {
		return api.GitOriginal{}, nil
	}
	o, err := s.cfg.Git.Original(r.Context(), r.URL.Query().Get("path"))
	if err != nil {
		return api.GitOriginal{}, err // a bad path is a 400 (see writeErr), a git failure a 500
	}
	return api.GitOriginal{Exists: o.Exists, Content: string(o.Content), Binary: o.Binary, TooLarge: o.TooLarge}, nil
}
