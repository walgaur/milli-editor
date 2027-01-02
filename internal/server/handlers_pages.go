package server

import (
	"encoding/json"
	"errors"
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
func (s *Server) pageEvents(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	fsEvents, unsubFS := s.cfg.Workspace.Events()
	defer unsubFS()
	var runLists <-chan api.RunList
	if s.cfg.Runs != nil {
		ch, unsub := s.cfg.Runs.Subscribe()
		defer unsub()
		runLists = ch
	}
	// System usage: as ?system=1 says, then switched by POST /pages/{client}/system
	// (a hidden page turns it off) without reopening the stream, which would lose the file
	// changes made meanwhile.
	var samples <-chan api.SystemStats
	var stopSamples func()
	setSystem := func(on bool) {
		switch {
		case s.cfg.System == nil || on == (stopSamples != nil):
		case on:
			samples, stopSamples = s.cfg.System.Subscribe()
		default:
			stopSamples()
			samples, stopSamples = nil, nil
		}
	}
	setSystem(q.Get("system") == "1")
	defer func() { setSystem(false) }()
	var gitStatus <-chan api.GitStatus
	if s.cfg.Git != nil {
		ch, unsub := s.cfg.Git.Subscribe()
		defer unsub()
		gitStatus = ch
	}
	var stream *pageStream
	var notify, replaced chan struct{}
	var systemWish chan bool
	client := q.Get("client")
	// A session no page has open ends after a while (the browser was closed).
	defer s.cfg.Auth.Attach(sessionCookie(r), client)()
	if client != "" {
		st, release := s.pages.attach(client)
		defer release()
		stream, notify, replaced, systemWish = st, st.notify, st.replaced, st.system
	}
	// A page connecting without the editor (it was taken while the page was away) is told.
	checked := client == ""
	streamSSE(w, r, func(send func(api.PageEventName, any) bool) bool {
		if !checked {
			checked = true
			if !s.pages.holdEditor(client) {
				send(api.PageEventTaken, struct{}{})
				return false
			}
		}
		select {
		case <-r.Context().Done():
			return false
		case <-replaced: // the page opened another
			return false
		case ev := <-fsEvents:
			return send(api.PageEventFS, ev)
		case l := <-runLists:
			return send(api.PageEventRuns, l)
		case st := <-samples:
			return send(api.PageEventSystem, st)
		case on := <-systemWish:
			setSystem(on)
			return true
		case st := <-gitStatus:
			return send(api.PageEventGit, st)
		case <-notify:
			events := s.pages.drain(stream)
			for i, e := range events {
				if !send(e.name, e.data) {
					s.pages.requeue(stream, events[i:]) // for when the page reconnects
					return false
				}
			}
			return true
		}
	})
}

// pageLeft: a page has gone (closed, reloaded, or lost the editor). Its runs stop; its
// terminals keep running for the next page.
func (s *Server) pageLeft(client string) {
	if s.cfg.Runner != nil {
		s.cfg.Runner.StopClient(client)
	}
	if s.cfg.Terminals != nil {
		s.cfg.Terminals.Detach(client)
	}
}

// errNoStream: a page asked for something on its event stream, and has none open.
var errNoStream = errors.New("the page has no event stream open")

// pageSystem switches system usage on or off on a page's open event stream.
func (s *Server) pageSystem(r *http.Request, in api.PageSystemRequest) (int, any, error) {
	if !s.pages.wantSystem(r.PathValue("client"), in.On) {
		return 0, nil, errNoStream
	}
	return http.StatusNoContent, nil, nil
}

// pageClose: a page is being closed or reloaded; it lets go at once (without waiting for
// its event stream's grace period), and its session doesn't wait for it as for a lost one.
func (s *Server) pageClose(w http.ResponseWriter, r *http.Request) {
	client := r.PathValue("client")
	s.cfg.Auth.PageClosed(sessionCookie(r), client)
	s.pages.release(client) // a reload claims the editor again at once
	s.pageLeft(client)
	w.WriteHeader(http.StatusNoContent)
}

// pageClaim: a page asks for the editor; Milli is open in one place at a time. With
// takeover it takes it from the page that has it, which is told and lets go.
func (s *Server) pageClaim(r *http.Request, req api.ClaimRequest) (int, any, error) {
	prev, ok := s.pages.claim(r.PathValue("client"), req.Takeover)
	if !ok {
		return 0, nil, errOpenElsewhere
	}
	if prev != "" {
		s.pages.publish(prev, api.PageEventTaken, struct{}{})
		s.pageLeft(prev)
	}
	return 0, nil, nil
}

// pageHandoff: a page that lost the editor leaves its unsaved edits (any JSON; only the
// page reads it) for the page that has it, which is told to collect them.
func (s *Server) pageHandoff(w http.ResponseWriter, r *http.Request) {
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxHandoffBytes))
	if _, tooBig := errors.AsType[*http.MaxBytesError](err); tooBig {
		writeError(w, http.StatusRequestEntityTooLarge, api.CodeBadRequest, "too much to hand over")
		return
	}
	if err != nil || !json.Valid(data) {
		writeError(w, http.StatusBadRequest, api.CodeBadRequest, "invalid JSON body")
		return
	}
	owner, ok := s.pages.leave(data)
	if !ok {
		writeError(w, http.StatusRequestEntityTooLarge, api.CodeBadRequest, "too much to hand over")
		return
	}
	if owner != "" {
		s.pages.publish(owner, api.PageEventHandoff, struct{}{})
	}
	w.WriteHeader(http.StatusNoContent)
}

// pageHandoffs: the page with the editor collects the unsaved edits left for it.
func (s *Server) pageHandoffs(r *http.Request) ([]json.RawMessage, error) {
	list, ok := s.pages.takeHandoffs(r.PathValue("client"))
	if !ok {
		return nil, errOpenElsewhere
	}
	return list, nil
}
