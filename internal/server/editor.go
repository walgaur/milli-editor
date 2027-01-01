package server

import (
	"encoding/json"
	"time"
)

// The editor lease: Milli is open in one place at a time (any tab, browser or device).
// The page with the editor may change things; others are told it's open somewhere else
// and can take it over. The page that loses it hands its unsaved edits over through the
// hub, for the page that took over to collect.

const (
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
	// maxHandoffBytes bounds the unsaved edits waiting for the page that took over, and
	// handoffTTL how long they wait.
	maxHandoffBytes = 64 << 20
	handoffTTL      = 10 * time.Minute
)

// editorLease is the pageHub's part about the editor (guarded by pageHub.mu).
type editorLease struct {
	owner     string    // the page with the editor ("" = none)
	claimedAt time.Time // when owner claimed it
	left      string    // the page that last lost the editor to another
	leftAt    time.Time
	handoffs  []handoff // unsaved edits for the page with the editor
	handBytes int
}

type handoff struct {
	data json.RawMessage
	at   time.Time
}

// ownerHereLocked reports whether the page with the editor is still there: connected (or
// dropped a moment ago), or claimed recently and still loading.
func (h *pageHub) ownerHereLocked(now time.Time) bool {
	if h.owner == "" {
		return false
	}
	if p, ok := h.pages[h.owner]; ok && p.connected {
		return p.stream != nil || now.Sub(p.droppedAt) < dropWait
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
	h.expireHandoffsLocked()
	if h.handBytes+len(data) > maxHandoffBytes {
		return "", false
	}
	h.handoffs = append(h.handoffs, handoff{data: data, at: time.Now()})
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
	h.expireHandoffsLocked()
	out := make([]json.RawMessage, 0, len(h.handoffs))
	for _, ho := range h.handoffs {
		out = append(out, ho.data)
	}
	h.handoffs, h.handBytes = nil, 0
	return out, true
}

// expireHandoffsLocked drops unsaved edits nobody collected in time.
func (h *pageHub) expireHandoffsLocked() {
	for len(h.handoffs) > 0 && time.Since(h.handoffs[0].at) > handoffTTL {
		h.handBytes -= len(h.handoffs[0].data)
		h.handoffs = h.handoffs[1:]
	}
}
