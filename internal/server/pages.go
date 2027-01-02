package server

import (
	"encoding/json"
	"strings"
	"sync"
	"time"

	"milli/internal/api"
)

// Pages: each page (browser tab, identified by the client id it sends) gets its events
// through its one event stream (GET /events), so it needs a single connection however
// many programs it runs: browsers allow only 6 connections per server for http:// pages,
// shared by all tabs. Events wait in the page's queue while its stream reconnects; a page
// whose stream stays away for pageGrace is gone (closed or reloaded), and its runs stop.
// A connection that died without a word is noticed by dropSilent and ends the same way.
//
// The same hub knows which page has the editor (editor.go).

const (
	// pageGrace: a page whose event stream stays disconnected this long is gone.
	pageGrace = 5 * time.Second
	// maxPageQueue bounds the events waiting for a page that is slow or reconnecting.
	// Past it a run's output is dropped, and its result says so; results and other events are
	// always kept, so a run never looks unfinished.
	maxPageQueue = 32 << 20
)

// pageHub holds the pages and the editor lease. Its state is shared by both (a page that
// is gone gives the editor up), so it has one lock.
type pageHub struct {
	grace  time.Duration
	onGone func(client string)

	mu    sync.Mutex
	pages map[string]*page

	editorLease // editor.go
}

type page struct {
	queue     []queuedEvent
	bytes     int
	lost      map[outputOf]bool // whose output was dropped (queue full), until its result
	stream    *pageStream       // its open event stream (nil: none)
	gone      *time.Timer
	connected bool      // its event stream has connected at least once
	droppedAt time.Time // when its last event stream closed
}

// outputOf names a run's output, or that of one of its test cases (-1: none).
type outputOf struct {
	run  string
	kase int
}

// pageStream is one connection of a page's event stream. A page has one at a time: a newer
// one replaces it, as the page only opens another when it lost the first, which the server
// may not have noticed yet.
type pageStream struct {
	page     *page
	notify   chan struct{} // events are waiting
	system   chan bool     // the latest "system usage on or off"
	replaced chan struct{} // closed when a newer stream takes over
}

// wake tells the stream that events are waiting.
func (st *pageStream) wake() {
	select {
	case st.notify <- struct{}{}:
	default:
	}
}

type queuedEvent struct {
	name api.PageEventName
	data json.RawMessage
}

func newPageHub(grace time.Duration, onGone func(client string)) *pageHub {
	return &pageHub{grace: grace, onGone: onGone, pages: map[string]*page{}}
}

// expect makes a page known before its event stream connects (it started a run): if the
// stream never connects, the page is gone after the grace period and its runs stop.
func (h *pageHub) expect(client string) {
	h.mu.Lock()
	h.getLocked(client)
	h.mu.Unlock()
}

// wantSystem tells a page's event stream to carry system usage or not; false when the page
// has no stream open.
func (h *pageHub) wantSystem(client string, on bool) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	p, ok := h.pages[client]
	if !ok || p.stream == nil {
		return false
	}
	// Only the latest wish counts: one waiting is replaced.
	select {
	case <-p.stream.system:
	default:
	}
	p.stream.system <- on
	return true
}

// getLocked returns the page, creating it (and its gone timer, until it connects).
func (h *pageHub) getLocked(client string) *page {
	p, ok := h.pages[client]
	if !ok {
		p = &page{}
		h.pages[client] = p
		h.armLocked(client, p)
	}
	return p
}

func (h *pageHub) armLocked(client string, p *page) {
	if p.gone != nil {
		p.gone.Stop()
	}
	p.gone = time.AfterFunc(h.grace, func() {
		h.mu.Lock()
		if h.pages[client] != p || p.stream != nil {
			h.mu.Unlock()
			return
		}
		delete(h.pages, client)
		if h.owner == client {
			h.owner = ""
		}
		h.mu.Unlock()
		if h.onGone != nil {
			h.onGone(client)
		}
	})
}

// publish queues an event for a page that is there (one that is gone gets nothing, and
// isn't brought back).
func (h *pageHub) publish(client string, name api.PageEventName, v any) {
	data, err := json.Marshal(v)
	if err != nil {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	p, ok := h.pages[client]
	if !ok {
		return
	}
	if e, ok := v.(api.PageRunEvent); ok {
		of := outputOf{run: e.Run, kase: -1}
		if e.Case != nil {
			of.kase = *e.Case
		}
		switch {
		case e.Type == api.RunEventOutput && p.bytes+len(data) > maxPageQueue:
			if p.lost == nil {
				p.lost = map[outputOf]bool{}
			}
			p.lost[of] = true // the page is far behind: it goes without this
			return
		case e.Result != nil && p.lost[of]:
			delete(p.lost, of)
			e.Result = withoutSome(*e.Result)
			if data, err = json.Marshal(e); err != nil {
				return
			}
		}
	}
	p.queue = append(p.queue, queuedEvent{name: name, data: data})
	p.bytes += len(data)
	if p.stream != nil {
		p.stream.wake()
	}
}

// withoutSome is a result some of whose output the page never got: it says so, and isn't a
// success (a test case can't be judged by half its output).
func withoutSome(res api.RunResult) *api.RunResult {
	if res.Status == api.StatusSuccess {
		res.Status = api.StatusOutputLimitExceeded
	}
	res.Message = strings.TrimSpace(res.Message + " Part of the output is missing: it was too much to show at once.")
	return &res
}

// attach marks a page connected (its gone timer stops) until release is called. A stream it
// still had open is replaced.
func (h *pageHub) attach(client string) (*pageStream, func()) {
	h.mu.Lock()
	defer h.mu.Unlock()
	p := h.getLocked(client)
	if p.stream != nil {
		close(p.stream.replaced)
	}
	st := &pageStream{page: p, notify: make(chan struct{}, 1), system: make(chan bool, 1), replaced: make(chan struct{})}
	p.stream = st
	p.connected = true
	if p.gone != nil {
		p.gone.Stop()
		p.gone = nil
	}
	st.wake() // deliver anything queued meanwhile
	return st, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		if p.stream != st {
			return // replaced, or released already
		}
		p.stream = nil
		p.droppedAt = time.Now()
		h.armLocked(client, p)
	}
}

// drain takes the page's queued events for st; none once a newer stream replaced it. What
// couldn't be sent goes back with requeue.
func (h *pageHub) drain(st *pageStream) []queuedEvent {
	h.mu.Lock()
	defer h.mu.Unlock()
	p := st.page
	if p.stream != st {
		return nil
	}
	q := p.queue
	p.queue, p.bytes = nil, 0
	return q
}

// requeue puts events taken by drain but not sent back at the front of the queue, so a
// stream that broke mid-way doesn't lose them: the page gets them when it reconnects, or
// now if it already has.
func (h *pageHub) requeue(st *pageStream, unsent []queuedEvent) {
	h.mu.Lock()
	defer h.mu.Unlock()
	p := st.page
	for _, e := range unsent {
		p.bytes += len(e.data)
	}
	p.queue = append(unsent, p.queue...)
	if p.stream != nil {
		p.stream.wake()
	}
}
