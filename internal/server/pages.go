package server

import (
	"encoding/json"
	"sync"
	"time"

	"milli/internal/api"
)

// Pages: each page (browser tab, identified by the client id it sends) gets its events
// through its one event stream (GET /events), so it needs a single connection however
// many programs it runs: browsers allow only 6 connections per server for http:// pages,
// shared by all tabs. Events wait in the page's queue while its stream reconnects; a page
// whose stream stays away for pageGrace is gone (closed or reloaded), and its runs stop.
//
// The same hub knows which page has the editor (editor.go).

const (
	// pageGrace: a page whose event stream stays disconnected this long is gone.
	pageGrace = 5 * time.Second
	// maxPageQueue bounds the events waiting for a page that is slow or reconnecting.
	// Past it a run's output is dropped; results and other events are always kept, so a
	// run never looks unfinished.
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
	system    chan bool // the latest "system usage on or off" for its event stream
	queue     []queuedEvent
	bytes     int
	notify    chan struct{}
	conns     int
	gone      *time.Timer
	connected bool      // its event stream has connected at least once
	droppedAt time.Time // when its last event stream closed
}

type queuedEvent struct {
	name string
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

// getLocked returns the page, creating it (and its gone timer, until it connects).
// wantSystem tells a page's event stream to carry system usage or not; false when the page
// has no stream open.
func (h *pageHub) wantSystem(client string, on bool) bool {
	h.mu.Lock()
	p, ok := h.pages[client]
	connected := ok && p.conns > 0
	h.mu.Unlock()
	if !connected {
		return false
	}
	// Only the latest wish counts: one waiting is replaced.
	select {
	case <-p.system:
	default:
	}
	p.system <- on
	return true
}

func (h *pageHub) getLocked(client string) *page {
	p, ok := h.pages[client]
	if !ok {
		p = &page{notify: make(chan struct{}, 1), system: make(chan bool, 1)}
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
		if h.pages[client] != p || p.conns > 0 {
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
func (h *pageHub) publish(client, name string, v any) {
	data, err := json.Marshal(v)
	if err != nil {
		return
	}
	h.mu.Lock()
	p, ok := h.pages[client]
	if !ok {
		h.mu.Unlock()
		return
	}
	if p.bytes+len(data) <= maxPageQueue || !droppable(v) {
		p.queue = append(p.queue, queuedEvent{name: name, data: data})
		p.bytes += len(data)
	}
	h.mu.Unlock()
	select {
	case p.notify <- struct{}{}:
	default:
	}
}

// droppable reports whether an event may be dropped when a page's queue is full: a run's
// output may (the page is far behind anyway); its result may not.
func droppable(v any) bool {
	e, ok := v.(api.PageRunEvent)
	return ok && e.Type == api.RunEventOutput
}

// attach marks a page connected (its gone timer stops) until release is called.
func (h *pageHub) attach(client string) (*page, func()) {
	h.mu.Lock()
	p := h.getLocked(client)
	p.conns++
	p.connected = true
	if p.gone != nil {
		p.gone.Stop()
		p.gone = nil
	}
	h.mu.Unlock()
	select {
	case p.notify <- struct{}{}: // deliver anything queued meanwhile
	default:
	}
	var once sync.Once
	return p, func() {
		once.Do(func() {
			h.mu.Lock()
			if p.conns--; p.conns == 0 && h.pages[client] == p {
				p.droppedAt = time.Now()
				h.armLocked(client, p)
			}
			h.mu.Unlock()
		})
	}
}

// drain takes the page's queued events. What couldn't be sent goes back with requeue.
func (h *pageHub) drain(p *page) []queuedEvent {
	h.mu.Lock()
	defer h.mu.Unlock()
	q := p.queue
	p.queue, p.bytes = nil, 0
	return q
}

// requeue puts events taken by drain but not sent back at the front of the queue, so a
// stream that broke mid-way doesn't lose them: the page gets them when it reconnects.
func (h *pageHub) requeue(p *page, unsent []queuedEvent) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, e := range unsent {
		p.bytes += len(e.data)
	}
	p.queue = append(unsent, p.queue...)
}
