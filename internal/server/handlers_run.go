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
func (h *handlers) runStart(_ *http.Request, in api.RunRequest) (int, any, error) {
	if in.Client == "" {
		return 0, nil, badRequest(errors.New("client is required"))
	}
	h.pages.expect(in.Client) // gets the run's events; if it never connects, the run stops
	req := runner.Request{
		FileName:    in.FileName,
		Language:    in.Language,
		Content:     in.Content,
		Stdin:       in.Stdin,
		Interactive: in.Interactive,
		Cases:       in.Cases,
		Path:        in.Path,
		Folder:      h.root(),
		Client:      in.Client,
	}
	var id string
	var started sync.WaitGroup // the events carry the id, which Start returns
	started.Add(1)
	id, err := h.cfg.Runner.Start(h.runCtx, req, func(e api.RunEvent) {
		started.Wait()
		h.pages.publish(in.Client, "run", api.PageRunEvent{Run: id, RunEvent: e})
	})
	started.Done()
	if err != nil {
		return 0, nil, err
	}
	return http.StatusAccepted, api.RunStarted{ID: id}, nil
}

// runStdin sends console input to an interactive run.
func (h *handlers) runStdin(r *http.Request, in api.StdinRequest) (int, any, error) {
	return 0, nil, h.cfg.Runner.WriteStdin(r.PathValue("id"), in.Data, in.EOF)
}

// runStop stops a run started from any browser tab.
func (h *handlers) runStop(w http.ResponseWriter, r *http.Request) {
	if err := h.cfg.Runner.StopRun(r.PathValue("id")); err != nil {
		writeErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// runs lists the runs in progress from every browser tab (the tray polls it).
func (h *handlers) runs(w http.ResponseWriter, _ *http.Request) {
	if h.cfg.Runs == nil {
		writeError(w, http.StatusNotFound, api.CodeNotFound, "the run list is not available")
		return
	}
	writeJSON(w, http.StatusOK, h.cfg.Runs.Snapshot())
}
