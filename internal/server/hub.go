package server

import (
	"encoding/json"
	"sync"
	"time"
)

const (
	// pageGrace: a page (browser tab) whose event stream stays disconnected this long is
	// gone (closed or reloaded); its programs are stopped. Short drops reconnect in time.
	pageGrace = 5 * time.Second
	// maxPageQueue bounds events waiting for a page that is slow or reconnecting.
	maxPageQueue = 128 << 20
)

// pageHub queues events for each page (browser tab), identified by the client id it sends,
// and notices when a page has gone. A page reads its queue over its one event stream
// (GET /events), so it needs a single connection however many programs it runs: browsers
// allow only 6 connections per server for http:// pages, shared by all tabs.
type pageHub struct {
	grace  time.Duration
	onGone func(client string)

	mu    sync.Mutex
	pages map[string]*page
}

type page struct {
	queue  []queuedEvent
	bytes  int
	notify chan struct{}
	conns  int
	gone   *time.Timer
}

type queuedEvent struct {
	name string
	data json.RawMessage
}

func newPageHub(grace time.Duration, onGone func(client string)) *pageHub {
	return &pageHub{grace: grace, onGone: onGone, pages: map[string]*page{}}
}

// getLocked returns the page, creating it (and its gone timer, until it connects).
func (h *pageHub) getLocked(client string) *page {
	p, ok := h.pages[client]
	if !ok {
		p = &page{notify: make(chan struct{}, 1)}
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
		h.mu.Unlock()
		if h.onGone != nil {
			h.onGone(client)
		}
	})
}

// publish queues an event for a page.
func (h *pageHub) publish(client, name string, v any) {
	data, err := json.Marshal(v)
	if err != nil {
		return
	}
	h.mu.Lock()
	p := h.getLocked(client)
	if p.bytes+len(data) <= maxPageQueue {
		p.queue = append(p.queue, queuedEvent{name: name, data: data})
		p.bytes += len(data)
	}
	h.mu.Unlock()
	select {
	case p.notify <- struct{}{}:
	default:
	}
}

// attach marks a page connected (its gone timer stops) until release is called.
func (h *pageHub) attach(client string) (*page, func()) {
	h.mu.Lock()
	p := h.getLocked(client)
	p.conns++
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
				h.armLocked(client, p)
			}
			h.mu.Unlock()
		})
	}
}

// drain takes the page's queued events.
func (h *pageHub) drain(p *page) []queuedEvent {
	h.mu.Lock()
	defer h.mu.Unlock()
	q := p.queue
	p.queue, p.bytes = nil, 0
	return q
}
