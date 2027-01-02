package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"sync"
	"time"

	"milli/internal/api"
)

// sseHeartbeat: a "ping" event sent this often keeps an idle event stream from being closed
// by proxies and browsers, and shows each side that the other is still there: dropSilent
// here, the page's own check there (pageEvents.ts, SILENT_MS: more than two of these).
const sseHeartbeat = 20 * time.Second

// sseRetry: how long a browser waits before it opens a dropped stream again (its own choice
// is about 3 s). Short, so the page is back right after Milli restarts.
const sseRetry = time.Second

// streamSSE answers with a Server-Sent Events stream: next is called repeatedly to wait
// for the next event and send it (as JSON in a "data:" line) until it returns false.
// Pings keep idle connections alive.
func streamSSE(w http.ResponseWriter, r *http.Request, next func(send func(event api.PageEventName, v any) bool) bool) {
	rc := http.NewResponseController(w)
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	if _, err := fmt.Fprintf(w, "retry: %d\n\n", sseRetry.Milliseconds()); err != nil || rc.Flush() != nil {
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
				write([]byte("event: ping\ndata: {}\n\n"))
			}
		}
	}()
	send := func(event api.PageEventName, v any) bool {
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
