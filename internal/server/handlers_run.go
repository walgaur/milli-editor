package server

import (
	"errors"
	"net/http"
	"sync"

	"milli/internal/api"
	"milli/internal/runner"
)

// runStart starts a run for a page (browser tab) and answers with its id at once. The run's
// events go to the page's event stream (GET /events?client=…), so a page needs one
// connection however many programs it runs. The run is stopped if the page goes away.
func (s *Server) runStart(_ *http.Request, in api.RunRequest) (int, any, error) {
	if in.Client == "" {
		return 0, nil, badRequest(errors.New("client is required"))
	}
	s.pages.expect(in.Client) // gets the run's events; if it never connects, the run stops
	req := runner.Request{
		FileName:    in.FileName,
		Language:    in.Language,
		Content:     in.Content,
		Stdin:       in.Stdin,
		Interactive: in.Interactive,
		Cases:       in.Cases,
		Rebuild:     in.Rebuild,
		Path:        in.Path,
		Folder:      s.root(),
		Client:      in.Client,
	}
	var id string
	var started sync.WaitGroup // the events carry the id, which Start returns
	started.Add(1)
	id, err := s.cfg.Runner.Start(s.runCtx, req, func(e api.RunEvent) {
		started.Wait()
		s.pages.publish(in.Client, api.PageEventRun, api.PageRunEvent{Run: id, RunEvent: e})
	})
	started.Done()
	if err != nil {
		return 0, nil, err
	}
	return http.StatusAccepted, api.RunStarted{ID: id}, nil
}

// runStdin sends console input to an interactive run.
func (s *Server) runStdin(r *http.Request, in api.StdinRequest) (int, any, error) {
	return 0, nil, s.cfg.Runner.WriteStdin(r.PathValue("id"), in.Data, in.EOF)
}

// runStop stops a run started from any browser tab.
func (s *Server) runStop(w http.ResponseWriter, r *http.Request) {
	if err := s.cfg.Runner.StopRun(r.PathValue("id")); err != nil {
		writeErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// runs lists the runs in progress from every browser tab (the tray polls it).
func (s *Server) runs(*http.Request) (api.RunList, error) {
	if s.cfg.Runs == nil {
		return api.RunList{}, &apiError{http.StatusNotFound, api.CodeNotFound, "the run list is not available"}
	}
	return s.cfg.Runs.Snapshot(), nil
}
