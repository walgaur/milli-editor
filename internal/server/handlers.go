package server

import (
	"encoding/json"
	"errors"
	"net/http"
	"sync"
	"time"

	"milli/internal/api"
	"milli/internal/runner"
)

const sseHeartbeat = 20 * time.Second

// handlers stay thin: decode → call a service → encode.
type handlers struct {
	cfg Config
}

func (h *handlers) info(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, api.Info{Name: "milli", Version: h.cfg.Version, APIVersion: api.APIVersion, OS: h.cfg.OS})
}

func (h *handlers) languages(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, h.cfg.Languages.List(r.Context()))
}

func (h *handlers) fonts(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, api.FontList{Fonts: h.cfg.Fonts.List(r.URL.Query().Get("refresh") == "1")})
}

func (h *handlers) getSettings(w http.ResponseWriter, _ *http.Request) {
	st, err := h.cfg.Settings.Settings()
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, st)
}

func (h *handlers) putSettings(w http.ResponseWriter, r *http.Request) {
	var in api.Settings
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		writeErr(w, err)
		return
	}
	saved, err := h.cfg.Settings.SaveSettings(in)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, saved)
}

func (h *handlers) getState(w http.ResponseWriter, _ *http.Request) {
	st, err := h.cfg.Settings.State()
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, st)
}

func (h *handlers) patchState(w http.ResponseWriter, r *http.Request) {
	var in api.StatePatch
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		writeErr(w, err)
		return
	}
	st, err := h.cfg.Settings.PatchState(in)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, st)
}

func (h *handlers) run(w http.ResponseWriter, r *http.Request) {
	var in api.RunRequest
	if err := decode(w, r, maxLargeBody, &in); err != nil {
		writeErr(w, err)
		return
	}
	res := h.cfg.Runner.RunBuffered(r.Context(), runner.Request{
		FileName: in.FileName,
		Language: in.Language,
		Content:  in.Content,
		Stdin:    in.Stdin,
	})
	writeJSON(w, http.StatusOK, res)
}

// runStream answers with newline-delimited JSON run events, flushed as they happen.
// Aborting the request stops the run.
func (h *handlers) runStream(w http.ResponseWriter, r *http.Request) {
	var in api.RunRequest
	if err := decode(w, r, maxRunBody, &in); err != nil {
		writeErr(w, err)
		return
	}
	rc := http.NewResponseController(w)
	w.Header().Set("Content-Type", "application/x-ndjson")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	enc := json.NewEncoder(w) // Encode ends every event with a newline
	h.cfg.Runner.RunStream(r.Context(), runner.Request{
		FileName:    in.FileName,
		Language:    in.Language,
		Content:     in.Content,
		Stdin:       in.Stdin,
		Interactive: in.Interactive,
		Cases:       in.Cases,
	}, func(e api.RunEvent) {
		if enc.Encode(e) == nil {
			_ = rc.Flush()
		}
	})
}

// runStdin sends input to an interactive run.
func (h *handlers) runStdin(w http.ResponseWriter, r *http.Request) {
	var in api.StdinRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		writeErr(w, err)
		return
	}
	if err := h.cfg.Runner.WriteStdin(r.PathValue("id"), in.Data, in.EOF); err != nil {
		writeErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handlers) getWorkspace(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, h.cfg.Workspace.Info())
}

func (h *handlers) putWorkspace(w http.ResponseWriter, r *http.Request) {
	var in api.OpenWorkspaceRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		writeErr(w, err)
		return
	}
	var err error
	switch {
	case in.Temporary && in.Path != "":
		err = badRequest(errors.New("give either path or temporary"))
	case in.Temporary:
		err = h.cfg.Workspace.UseTemporary()
	default:
		err = h.cfg.Workspace.Open(in.Path)
	}
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, h.cfg.Workspace.Info())
}

func (h *handlers) moveWorkspace(w http.ResponseWriter, r *http.Request) {
	var in api.MoveWorkspaceRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		writeErr(w, err)
		return
	}
	if err := h.cfg.Workspace.MoveTemporary(in.Path, in.Overwrite); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, h.cfg.Workspace.Info())
}

func (h *handlers) reveal(w http.ResponseWriter, r *http.Request) {
	var in api.RevealRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		writeErr(w, err)
		return
	}
	if err := h.cfg.Workspace.Reveal(in.Path); err != nil {
		writeErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handlers) browse(w http.ResponseWriter, r *http.Request) {
	res, err := h.cfg.Workspace.Browse(r.URL.Query().Get("path"))
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *handlers) makeFolder(w http.ResponseWriter, r *http.Request) {
	var in api.MakeFolderRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		writeErr(w, err)
		return
	}
	path, err := h.cfg.Workspace.MakeFolder(in.Parent, in.Name)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, api.MakeFolderResult{Path: path})
}

func (h *handlers) tree(w http.ResponseWriter, r *http.Request) {
	res, err := h.cfg.Workspace.Tree(r.URL.Query().Get("path"))
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *handlers) readFile(w http.ResponseWriter, r *http.Request) {
	res, err := h.cfg.Workspace.Read(r.URL.Query().Get("path"))
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *handlers) saveFile(w http.ResponseWriter, r *http.Request) {
	var in api.SaveFileRequest
	if err := decode(w, r, maxLargeBody, &in); err != nil {
		writeErr(w, err)
		return
	}
	res, err := h.cfg.Workspace.Save(in)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *handlers) createFile(w http.ResponseWriter, r *http.Request) {
	var in api.PathRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		writeErr(w, err)
		return
	}
	res, err := h.cfg.Workspace.CreateFile(in.Path)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, res)
}

func (h *handlers) createDir(w http.ResponseWriter, r *http.Request) {
	var in api.PathRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		writeErr(w, err)
		return
	}
	if err := h.cfg.Workspace.CreateDir(in.Path); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, in)
}

func (h *handlers) rename(w http.ResponseWriter, r *http.Request) {
	var in api.RenameRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		writeErr(w, err)
		return
	}
	if err := h.cfg.Workspace.Rename(in.From, in.To); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, in)
}

func (h *handlers) deleteEntry(w http.ResponseWriter, r *http.Request) {
	if err := h.cfg.Workspace.Delete(r.URL.Query().Get("path")); err != nil {
		writeErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handlers) getCases(w http.ResponseWriter, r *http.Request) {
	out, err := h.cfg.Workspace.TestCases(r.URL.Query().Get("path"))
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) putCases(w http.ResponseWriter, r *http.Request) {
	var in api.TestCases
	if err := decode(w, r, maxRunBody, &in); err != nil {
		writeErr(w, err)
		return
	}
	if err := h.cfg.Workspace.SaveTestCases(in); err != nil {
		writeErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handlers) system(w http.ResponseWriter, _ *http.Request) {
	if h.cfg.System == nil {
		writeError(w, http.StatusNotFound, api.CodeNotFound, "system usage is not available")
		return
	}
	writeJSON(w, http.StatusOK, h.cfg.System.Snapshot())
}

// systemEvents streams a SystemStats sample every couple of seconds as Server-Sent Events.
// Sampling runs only while at least one stream is open.
func (h *handlers) systemEvents(w http.ResponseWriter, r *http.Request) {
	if h.cfg.System == nil {
		writeError(w, http.StatusNotFound, api.CodeNotFound, "system usage is not available")
		return
	}
	samples, unsubscribe := h.cfg.System.Subscribe()
	defer unsubscribe()
	streamSSE(w, r, func(send func(any) bool) bool {
		select {
		case <-r.Context().Done():
			return false
		case st := <-samples:
			return send(st)
		}
	})
}

// events streams workspace changes as Server-Sent Events.
func (h *handlers) events(w http.ResponseWriter, r *http.Request) {
	events, unsubscribe := h.cfg.Workspace.Events()
	defer unsubscribe()
	streamSSE(w, r, func(send func(any) bool) bool {
		select {
		case <-r.Context().Done():
			return false
		case ev := <-events:
			return send(ev)
		}
	})
}

// streamSSE answers with a Server-Sent Events stream: next is called repeatedly to wait
// for the next event and send it (as JSON in a "data:" line) until it returns false.
// Comments keep idle connections alive.
func streamSSE(w http.ResponseWriter, r *http.Request, next func(send func(any) bool) bool) {
	rc := http.NewResponseController(w)
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	if _, err := w.Write([]byte(": connected\n\n")); err != nil || rc.Flush() != nil {
		return
	}
	var mu sync.Mutex // send and the heartbeat both write
	write := func(b []byte) bool {
		mu.Lock()
		defer mu.Unlock()
		if _, err := w.Write(b); err != nil {
			return false
		}
		return rc.Flush() == nil
	}
	done := make(chan struct{})
	var wg sync.WaitGroup
	defer func() {
		close(done)
		wg.Wait() // the heartbeat must not write after the handler returned
	}()
	wg.Add(1)
	go func() {
		defer wg.Done()
		heartbeat := time.NewTicker(sseHeartbeat)
		defer heartbeat.Stop()
		for {
			select {
			case <-done:
				return
			case <-r.Context().Done():
				return
			case <-heartbeat.C:
				write([]byte(": ping\n\n"))
			}
		}
	}()
	send := func(v any) bool {
		data, err := json.Marshal(v)
		if err != nil {
			return true // skip it
		}
		return write(append(append([]byte("data: "), data...), '\n', '\n'))
	}
	for next(send) {
	}
}
