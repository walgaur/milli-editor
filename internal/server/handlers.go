package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"milli/internal/api"
	"milli/internal/runner"
)

const sseHeartbeat = 20 * time.Second

// handlers stay thin: decode → call a service → encode.
type handlers struct {
	cfg    Config
	pages  *pageHub
	runCtx context.Context // runs started with POST /run/start
}

func (h *handlers) info(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, api.Info{Name: "milli", Version: h.cfg.Version, APIVersion: api.APIVersion, OS: h.cfg.OS})
}

// languages lists the languages with their compilers/interpreters; ?refresh=1 looks for
// them again (the refresh button by the version).
func (h *handlers) languages(w http.ResponseWriter, r *http.Request) {
	if r.URL.Query().Get("refresh") == "1" {
		h.cfg.Languages.Refresh()
	}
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
	if h.cfg.Git != nil {
		h.cfg.Git.Touch() // git changes may have been turned on or off
	}
	// Turning the terminal off (or remote use) ends the terminals that are open.
	if _, disabled := h.terminalSettings(); disabled != "" && h.cfg.Terminals != nil {
		h.cfg.Terminals.CloseAll()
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
	release, err := h.cfg.Runner.Admit(in.Client)
	if err != nil {
		writeErr(w, err)
		return
	}
	defer release()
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
		Path:        in.Path,
		Folder:      h.cfg.Workspace.Root(),
		Client:      in.Client,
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

// runStart starts a run for a page (browser tab) and answers with its id at once. The run's
// events go to the page's event stream (GET /events?client=…), so a page needs one
// connection however many programs it runs. The run is stopped if the page goes away.
func (h *handlers) runStart(w http.ResponseWriter, r *http.Request) {
	var in api.RunRequest
	if err := decode(w, r, maxRunBody, &in); err != nil {
		writeErr(w, err)
		return
	}
	if in.Client == "" {
		writeError(w, http.StatusBadRequest, api.CodeBadRequest, "client is required")
		return
	}
	release, err := h.cfg.Runner.Admit(in.Client)
	if err != nil {
		writeErr(w, err)
		return
	}
	id := runner.NewRunID()
	req := runner.Request{
		FileName:    in.FileName,
		Language:    in.Language,
		Content:     in.Content,
		Stdin:       in.Stdin,
		Interactive: in.Interactive,
		Cases:       in.Cases,
		Path:        in.Path,
		Folder:      h.cfg.Workspace.Root(),
		Client:      in.Client,
		ID:          id,
	}
	go func() {
		defer release()
		h.cfg.Runner.RunStream(h.runCtx, req, func(e api.RunEvent) {
			h.pages.publish(in.Client, "run", api.PageRunEvent{Run: id, RunEvent: e})
		})
	}()
	writeJSON(w, http.StatusAccepted, api.RunStarted{ID: id})
}

// pageEvents is a page's one event stream: file changes ("fs"), the runs in progress
// ("runs"), system usage ("system", with ?system=1) and its own runs' events ("run", with
// ?client=…). Browsers allow only 6 connections per http:// server for all tabs together,
// so each page keeps just this one open.
func (h *handlers) pageEvents(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	fsEvents, unsubFS := h.cfg.Workspace.Events()
	defer unsubFS()
	var runLists <-chan api.RunList
	if h.cfg.Runs != nil {
		ch, unsub := h.cfg.Runs.Subscribe()
		defer unsub()
		runLists = ch
	}
	var samples <-chan api.SystemStats
	if q.Get("system") == "1" && h.cfg.System != nil {
		ch, unsub := h.cfg.System.Subscribe()
		defer unsub()
		samples = ch
	}
	var gitStatus <-chan api.GitStatus
	if h.cfg.Git != nil {
		ch, unsub := h.cfg.Git.Subscribe()
		defer unsub()
		gitStatus = ch
	}
	var mine *page
	var notify chan struct{}
	client := q.Get("client")
	if client != "" {
		p, release := h.pages.attach(client)
		defer release()
		mine, notify = p, p.notify
	}
	// A page connecting without the editor (it was taken while the page was away) is told.
	checked := client == ""
	streamSSE(w, r, func(send func(string, any) bool) bool {
		if !checked {
			checked = true
			if !h.pages.holdEditor(client) {
				send("taken", struct{}{})
				return false
			}
		}
		select {
		case <-r.Context().Done():
			return false
		case ev := <-fsEvents:
			return send("fs", ev)
		case l := <-runLists:
			return send("runs", l)
		case st := <-samples:
			return send("system", st)
		case st := <-gitStatus:
			return send("git", st)
		case <-notify:
			for _, e := range h.pages.drain(mine) {
				if !send(e.name, e.data) {
					return false
				}
			}
			return true
		}
	})
}

// pageClose: a page (browser tab) is being closed or reloaded; its runs stop right away
// (without waiting for its event stream's grace period).
func (h *handlers) pageClose(w http.ResponseWriter, r *http.Request) {
	client := r.PathValue("client")
	h.pages.release(client) // a reload claims the editor again at once
	h.cfg.Runner.StopClient(client)
	w.WriteHeader(http.StatusNoContent)
}

// openElsewhere is the message for pages that don't have the editor.
const openElsewhere = "Milli editor is open in another tab, browser or device."

// pageClaim: a page asks for the editor; Milli is open in one place at a time. With
// takeover it takes it from the page that has it, which is told and has its runs stopped.
func (h *handlers) pageClaim(w http.ResponseWriter, r *http.Request) {
	var req api.ClaimRequest
	if err := decode(w, r, 1<<10, &req); err != nil {
		writeErr(w, err)
		return
	}
	prev, ok := h.pages.claim(r.PathValue("client"), req.Takeover)
	if !ok {
		writeError(w, http.StatusConflict, api.CodeOpenElsewhere, openElsewhere)
		return
	}
	if prev != "" {
		h.pages.publish(prev, "taken", struct{}{})
		if h.cfg.Runner != nil {
			h.cfg.Runner.StopClient(prev)
		}
		if h.cfg.Terminals != nil {
			h.cfg.Terminals.Detach(prev) // they carry on in the page that took over
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

// pageHandoff: a page that lost the editor leaves its unsaved edits (any JSON; only the
// editor reads it) for the page that has it, which is told to collect them.
func (h *handlers) pageHandoff(w http.ResponseWriter, r *http.Request) {
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxHandoffBytes))
	if err != nil {
		writeError(w, http.StatusRequestEntityTooLarge, api.CodeBadRequest, "too much to hand over")
		return
	}
	if !json.Valid(data) {
		writeError(w, http.StatusBadRequest, api.CodeBadRequest, "invalid JSON body")
		return
	}
	owner, ok := h.pages.leave(data)
	if !ok {
		writeError(w, http.StatusRequestEntityTooLarge, api.CodeBadRequest, "too much to hand over")
		return
	}
	if owner != "" {
		h.pages.publish(owner, "handoff", struct{}{})
	}
	w.WriteHeader(http.StatusNoContent)
}

// pageHandoffs: the page with the editor collects the unsaved edits left for it.
func (h *handlers) pageHandoffs(w http.ResponseWriter, r *http.Request) {
	list, ok := h.pages.takeHandoffs(r.PathValue("client"))
	if !ok {
		writeError(w, http.StatusConflict, api.CodeOpenElsewhere, openElsewhere)
		return
	}
	writeJSON(w, http.StatusOK, list)
}

// pageHeader carries the editor page's client id on API requests.
const pageHeader = "X-Milli-Page"

// requireEditor refuses changes from an editor page that doesn't have the editor (one
// left open elsewhere, e.g. a laptop waking up): only one place edits at a time.
// Requests without the header (the tray, the CLI) and the /pages endpoints pass.
func (h *handlers) requireEditor(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		write := r.Method != http.MethodGet && r.Method != http.MethodHead
		if write && !strings.HasPrefix(r.URL.Path, "/api/v1/pages/") && !h.pages.mayWrite(r.Header.Get(pageHeader)) {
			writeError(w, http.StatusConflict, api.CodeOpenElsewhere, openElsewhere)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// runStop stops a run started from any browser tab.
func (h *handlers) runStop(w http.ResponseWriter, r *http.Request) {
	if err := h.cfg.Runner.StopRun(r.PathValue("id")); err != nil {
		writeErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handlers) runs(w http.ResponseWriter, _ *http.Request) {
	if h.cfg.Runs == nil {
		writeError(w, http.StatusNotFound, api.CodeNotFound, "the run list is not available")
		return
	}
	writeJSON(w, http.StatusOK, h.cfg.Runs.Snapshot())
}

// runsEvents streams the list of runs in progress (from every browser tab) whenever it
// changes, and every couple of seconds while something runs.
func (h *handlers) runsEvents(w http.ResponseWriter, r *http.Request) {
	if h.cfg.Runs == nil {
		writeError(w, http.StatusNotFound, api.CodeNotFound, "the run list is not available")
		return
	}
	lists, unsubscribe := h.cfg.Runs.Subscribe()
	defer unsubscribe()
	streamSSE(w, r, func(send func(string, any) bool) bool {
		select {
		case <-r.Context().Done():
			return false
		case l := <-lists:
			return send("", l)
		}
	})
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

// listFiles lists every file in the open folder, for quick open.
func (h *handlers) listFiles(w http.ResponseWriter, _ *http.Request) {
	out, err := h.cfg.Workspace.ListFiles()
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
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

// duplicate copies a file or folder next to itself; answers with the copy's path.
func (h *handlers) duplicate(w http.ResponseWriter, r *http.Request) {
	var in api.DuplicateRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		writeErr(w, err)
		return
	}
	dst, err := h.cfg.Workspace.Duplicate(in.Path)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, api.DuplicateRequest{Path: dst})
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
	streamSSE(w, r, func(send func(string, any) bool) bool {
		select {
		case <-r.Context().Done():
			return false
		case st := <-samples:
			return send("", st)
		}
	})
}

// events streams workspace changes as Server-Sent Events.
func (h *handlers) events(w http.ResponseWriter, r *http.Request) {
	events, unsubscribe := h.cfg.Workspace.Events()
	defer unsubscribe()
	streamSSE(w, r, func(send func(string, any) bool) bool {
		select {
		case <-r.Context().Done():
			return false
		case ev := <-events:
			return send("", ev)
		}
	})
}

// streamSSE answers with a Server-Sent Events stream: next is called repeatedly to wait
// for the next event and send it (as JSON in a "data:" line) until it returns false.
// Comments keep idle connections alive.
func streamSSE(w http.ResponseWriter, r *http.Request, next func(send func(event string, v any) bool) bool) {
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
	send := func(event string, v any) bool {
		data, err := json.Marshal(v) // json.RawMessage passes through as is
		if err != nil {
			return true // skip it
		}
		var b []byte
		if event != "" {
			b = append(append(append(b, "event: "...), event...), '\n')
		}
		b = append(append(append(b, "data: "...), data...), '\n', '\n')
		return write(b)
	}
	for next(send) {
	}
}
