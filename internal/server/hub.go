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
	// claimWait: a page that claimed the editor holds it this long before its event stream
	// connects (it loads its data first); after that, while connected.
	claimWait = 10 * time.Second
	// dropWait: the editor's page keeps it this long after its event stream drops, so a
	// quick reconnect doesn't lose it. A closed page lets go at once (POST /pages/…/close);
	// one that was killed is free after this.
	dropWait = 1500 * time.Millisecond
	// leaveGrace: a page that lost the editor to another may still write this long, to
	// save what it had pending (test cases, settings) before it hands over.
	leaveGrace = 5 * time.Second
	// maxHandoffBytes bounds the unsaved edits waiting for the page that took over.
	maxHandoffBytes = 64 << 20
)

// pageHub queues events for each page (browser tab), identified by the client id it sends,
// and notices when a page has gone. A page reads its queue over its one event stream
// (GET /events), so it needs a single connection however many programs it runs: browsers
// allow only 6 connections per server for http:// pages, shared by all tabs.
//
// The hub also knows which page has the editor: Milli is open in one place at a time
// (any tab, browser or device). Others are told it's open somewhere else and can take
// it over; the page that loses it hands its unsaved edits over through the hub.
type pageHub struct {
	grace  time.Duration
	onGone func(client string)

	mu    sync.Mutex
	pages map[string]*page

	owner     string    // the page with the editor ("" = none)
	claimedAt time.Time // when owner claimed it
	left      string    // the page that last lost the editor to another
	leftAt    time.Time
	handoffs  []json.RawMessage // unsaved edits for the page with the editor
	handBytes int
}

type page struct {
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
		if h.owner == client {
			h.owner = ""
		}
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

// drain takes the page's queued events.
func (h *pageHub) drain(p *page) []queuedEvent {
	h.mu.Lock()
	defer h.mu.Unlock()
	q := p.queue
	p.queue, p.bytes = nil, 0
	return q
}

// ownerHereLocked reports whether the page with the editor is still there: connected (or
// dropped a moment ago), or claimed recently and still loading.
func (h *pageHub) ownerHereLocked(now time.Time) bool {
	if h.owner == "" {
		return false
	}
	if p, ok := h.pages[h.owner]; ok && p.connected {
		return p.conns > 0 || now.Sub(p.droppedAt) < dropWait
	}
	return now.Sub(h.claimedAt) < claimWait
}

// claim gives client the editor. While another page has it, claim fails unless takeover;
// then that page loses it and is returned as prev (to be told and have its runs stopped).
func (h *pageHub) claim(client string, takeover bool) (prev string, ok bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	now := time.Now()
	if h.owner != "" && h.owner != client && h.ownerHereLocked(now) {
		if !takeover {
			return "", false
		}
		prev = h.owner
		h.left, h.leftAt = prev, now
	}
	h.owner, h.claimedAt = client, now
	return prev, true
}

// release: client is going away (closed or reloaded); if it had the editor, nobody has.
func (h *pageHub) release(client string) {
	h.mu.Lock()
	if h.owner == client {
		h.owner = ""
	}
	h.mu.Unlock()
}

// mayWrite reports whether client may change things: it has the editor, nobody has, or it
// just lost it and is saving what it had pending. An empty client (not an editor page,
// e.g. the tray) always may.
func (h *pageHub) mayWrite(client string) bool {
	if client == "" {
		return true
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.owner == "" || h.owner == client || (client == h.left && time.Since(h.leftAt) < leaveGrace)
}

// holdEditor reports whether client has the editor, taking it if nobody has (a page that
// reconnects after its laptop slept through the grace period carries on).
func (h *pageHub) holdEditor(client string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.owner == "" {
		h.owner, h.claimedAt = client, time.Now()
	}
	return h.owner == client
}

// leave keeps a page's unsaved edits for the page with the editor and returns that page
// (to be told), or "" if nobody has it yet (it collects them once it does).
func (h *pageHub) leave(data json.RawMessage) (owner string, ok bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.handBytes+len(data) > maxHandoffBytes {
		return "", false
	}
	h.handoffs = append(h.handoffs, data)
	h.handBytes += len(data)
	return h.owner, true
}

// takeHandoffs returns the unsaved edits left for client, if it has the editor.
func (h *pageHub) takeHandoffs(client string) ([]json.RawMessage, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.owner != client {
		return nil, false
	}
	out := h.handoffs
	h.handoffs, h.handBytes = nil, 0
	if out == nil {
		out = []json.RawMessage{}
	}
	return out, true
}
