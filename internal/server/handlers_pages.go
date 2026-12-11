package server

import (
	"encoding/json"
	"io"
	"net/http"

	"milli/internal/api"
)

// openElsewhere is the message for pages that don't have the editor.
const openElsewhere = "Milli is open in another tab, browser or device."

// pageEvents is a page's one event stream: file changes ("fs"), the runs in progress
// ("runs"), system usage ("system", with ?system=1), git status ("git") and, with
// ?client=…, its own events ("run", "taken", "handoff"). Browsers allow only 6 connections
// per http:// server for all tabs together, so each page keeps just this one open.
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
	if h.cfg.Auth != nil {
		// A session no page has open ends after a while (the browser was closed).
		defer h.cfg.Auth.Attach(sessionCookie(r))()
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
			events := h.pages.drain(mine)
			for i, e := range events {
				if !send(e.name, e.data) {
					h.pages.requeue(mine, events[i:]) // for when the page reconnects
					return false
				}
			}
			return true
		}
	})
}

// pageLeft: a page has gone (closed, reloaded, or lost the editor). Its runs stop; its
// terminals keep running for the next page.
func (h *handlers) pageLeft(client string) {
	if h.cfg.Runner != nil {
		h.cfg.Runner.StopClient(client)
	}
	if h.cfg.Terminals != nil {
		h.cfg.Terminals.Detach(client)
	}
}

// pageClose: a page is being closed or reloaded; it lets go at once (without waiting for
// its event stream's grace period).
func (h *handlers) pageClose(w http.ResponseWriter, r *http.Request) {
	client := r.PathValue("client")
	h.pages.release(client) // a reload claims the editor again at once
	h.pageLeft(client)
	w.WriteHeader(http.StatusNoContent)
}

// pageClaim: a page asks for the editor; Milli is open in one place at a time. With
// takeover it takes it from the page that has it, which is told and lets go.
func (h *handlers) pageClaim(w http.ResponseWriter, r *http.Request) {
	var req api.ClaimRequest
	if err := decode(w, r, maxSmallBody, &req); err != nil {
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
		h.pageLeft(prev)
	}
	w.WriteHeader(http.StatusNoContent)
}

// pageHandoff: a page that lost the editor leaves its unsaved edits (any JSON; only the
// page reads it) for the page that has it, which is told to collect them.
func (h *handlers) pageHandoff(w http.ResponseWriter, r *http.Request) {
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxHandoffBytes))
	if _, tooBig := err.(*http.MaxBytesError); tooBig {
		writeError(w, http.StatusRequestEntityTooLarge, api.CodeBadRequest, "too much to hand over")
		return
	}
	if err != nil || !json.Valid(data) {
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
