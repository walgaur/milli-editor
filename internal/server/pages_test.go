package server

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"milli/internal/api"
)

// File changes reach the page's event stream as "fs" events.
func TestFileEventsOnEventStream(t *testing.T) {
	s, _ := newTestServer(t)
	ts := httptest.NewServer(s.handler)
	t.Cleanup(ts.Close) // after the stream is cancelled (cleanups run last-first)

	stream := openEvents(t, s, ts, "")
	create, _ := http.NewRequest("POST", ts.URL+"/api/v1/fs/file", strings.NewReader(`{"path":"new.py"}`))
	create.Host = host
	create.AddCookie(sessionCookieOf(s))
	if cr, err := http.DefaultClient.Do(create); err != nil || cr.StatusCode != 201 {
		t.Fatalf("create: %v %v", err, cr)
	}
	stream.waitFor(t, "event: fs\ndata: {\"type\":\"created\",\"path\":\"new.py\"}\n\n")
}

// eventStream reads a GET /events response.
type eventStream struct {
	body io.ReadCloser
	got  string
}

// openEvents opens the event stream with the given query ("" for none) and checks it is
// Server-Sent Events.
func openEvents(t *testing.T, s *Server, ts *httptest.Server, query string) *eventStream {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	r, _ := http.NewRequestWithContext(ctx, "GET", ts.URL+"/api/v1/events"+query, nil)
	r.Host = host
	r.AddCookie(sessionCookieOf(s))
	resp, err := http.DefaultClient.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { resp.Body.Close() })
	if ct := resp.Header.Get("Content-Type"); ct != "text/event-stream" {
		t.Fatalf("content type %q", ct)
	}
	es := &eventStream{body: resp.Body}
	es.waitFor(t, "retry: 1000\n\n")
	return es
}

// waitFor reads until want has arrived.
func (es *eventStream) waitFor(t *testing.T, want string) {
	t.Helper()
	buf := make([]byte, 4096)
	for !strings.Contains(es.got, want) {
		n, err := es.body.Read(buf)
		if err != nil {
			t.Fatalf("waiting for %q: %v (got %q)", want, err, es.got)
		}
		es.got += string(buf[:n])
	}
}

type fakeSystem struct{}

func (fakeSystem) Subscribe() (<-chan api.SystemStats, func()) {
	ch := make(chan api.SystemStats, 1)
	ch <- api.SystemStats{Time: 2}
	return ch, func() {}
}

// System usage is on the event stream only for pages that ask for it (system=1).
func TestSystemOnEventStream(t *testing.T) {
	s, _ := newTestServer(t)
	s.cfg.System = fakeSystem{}
	s.handler = s.routes()
	ts := httptest.NewServer(s.handler)
	t.Cleanup(ts.Close) // after the stream is cancelled (cleanups run last-first)
	stream := openEvents(t, s, ts, "?system=1")
	stream.waitFor(t, "event: system\ndata: {")
	if !strings.Contains(stream.got, `"time":2`) {
		t.Fatalf("stream = %q", stream.got)
	}
}

// countingSystem is a sampler that counts who listens.
type countingSystem struct{ listening *atomic.Int32 }

func (c countingSystem) Subscribe() (<-chan api.SystemStats, func()) {
	c.listening.Add(1)
	ch := make(chan api.SystemStats, 1)
	ch <- api.SystemStats{Time: 3}
	return ch, func() { c.listening.Add(-1) }
}

// A page switches system usage on and off on its open stream (hidden, shown again), so
// the stream never closes and no file change made meanwhile is lost.
func TestSystemSwitchedOnTheOpenStream(t *testing.T) {
	s, _ := newTestServer(t)
	listening := &atomic.Int32{}
	s.cfg.System = countingSystem{listening}
	s.handler = s.routes()
	ts := httptest.NewServer(s.handler)
	t.Cleanup(ts.Close)
	if rec := do(t, s, req{method: "POST", path: "/api/v1/pages/p1/system", body: `{"on":true}`}); rec.Code != http.StatusNotFound {
		t.Fatalf("no stream open: %d", rec.Code)
	}
	stream := openEvents(t, s, ts, "?client=p1&system=0")
	waitUntil := func(what string, ok func() bool) {
		t.Helper()
		for deadline := time.Now().Add(5 * time.Second); !ok(); time.Sleep(10 * time.Millisecond) {
			if time.Now().After(deadline) {
				t.Fatal(what)
			}
		}
	}
	if rec := do(t, s, req{method: "POST", path: "/api/v1/pages/p1/system", body: `{"on":true}`}); rec.Code != http.StatusNoContent {
		t.Fatalf("on: %d %s", rec.Code, rec.Body)
	}
	stream.waitFor(t, "event: system\ndata: {")
	waitUntil("not listening after on", func() bool { return listening.Load() == 1 })
	if rec := do(t, s, req{method: "POST", path: "/api/v1/pages/p1/system", body: `{"on":false}`}); rec.Code != http.StatusNoContent {
		t.Fatalf("off: %d %s", rec.Code, rec.Body)
	}
	waitUntil("still listening after off", func() bool { return listening.Load() == 0 })
	// The same stream still carries file changes.
	if _, err := s.cfg.Workspace.CreateFile("after.txt"); err != nil {
		t.Fatal(err)
	}
	stream.waitFor(t, `"path":"after.txt"`)
}

// Milli is open in one place at a time: a second page is refused until it takes over; the
// page that lost it is told, can't change anything, and hands its edits over.
func TestOneEditorAtATime(t *testing.T) {
	s, _ := newTestServer(t)
	claim := func(page string, takeover bool) *httptest.ResponseRecorder {
		return do(t, s, req{method: "POST", path: "/api/v1/pages/" + page + "/claim", body: fmt.Sprintf(`{"takeover":%t}`, takeover)})
	}
	save := func(page string) int {
		return do(t, s, req{method: "PUT", path: "/api/v1/fs/file", body: `{"path":"a.txt","content":"x","baseVersion":""}`, page: page}).Code
	}

	if rec := claim("a", false); rec.Code != 204 {
		t.Fatalf("first claim: %d %s", rec.Code, rec.Body)
	}
	if rec := claim("a", false); rec.Code != 204 {
		t.Fatalf("claiming again: %d", rec.Code)
	}
	if rec := claim("b", false); rec.Code != 409 || errCode(t, rec) != api.CodeOpenElsewhere {
		t.Fatalf("second page: %d %s", rec.Code, rec.Body)
	}
	if got := save("a"); got != 200 {
		t.Fatalf("save by the editor: %d", got)
	}
	if got := save("b"); got != 409 {
		t.Fatalf("save by the other page: %d", got)
	}
	if got := save(""); got != 200 {
		t.Fatalf("save without a page (tray, CLI): %d", got)
	}
	if rec := do(t, s, req{method: "GET", path: "/api/v1/fs/tree", page: "b"}); rec.Code != 200 {
		t.Fatalf("reading from the other page: %d", rec.Code)
	}

	// b takes over: a is told, may still save what it had pending for a moment.
	if rec := claim("b", true); rec.Code != 204 {
		t.Fatalf("takeover: %d %s", rec.Code, rec.Body)
	}
	if got := save("b"); got != 200 {
		t.Fatalf("save after takeover: %d", got)
	}
	if got := save("a"); got != 200 {
		t.Fatalf("pending save right after losing the editor: %d", got)
	}
	if got := save("c"); got != 409 {
		t.Fatalf("save by a third page: %d", got)
	}

	// a hands its unsaved edits over; only the page with the editor collects them, once.
	if rec := do(t, s, req{method: "POST", path: "/api/v1/pages/a/handoff", body: `{"files":[1]}`}); rec.Code != 204 {
		t.Fatalf("handoff: %d %s", rec.Code, rec.Body)
	}
	if rec := do(t, s, req{method: "POST", path: "/api/v1/pages/a/handoffs"}); rec.Code != 409 {
		t.Fatalf("collected by a page without the editor: %d", rec.Code)
	}
	rec := do(t, s, req{method: "POST", path: "/api/v1/pages/b/handoffs"})
	if rec.Code != 200 || strings.TrimSpace(rec.Body.String()) != `[{"files":[1]}]` {
		t.Fatalf("collect: %d %s", rec.Code, rec.Body)
	}
	rec = do(t, s, req{method: "POST", path: "/api/v1/pages/b/handoffs"})
	if strings.TrimSpace(rec.Body.String()) != `[]` {
		t.Fatalf("collected twice: %s", rec.Body)
	}

	// Closing (or reloading) the page frees the editor at once.
	do(t, s, req{method: "POST", path: "/api/v1/pages/b/close"})
	if rec := claim("c", false); rec.Code != 204 {
		t.Fatalf("claim after the editor closed: %d", rec.Code)
	}
}

func TestEditorFreedWhenItsPageIsGone(t *testing.T) {
	hub := newPageHub(30*time.Millisecond, nil)
	if _, ok := hub.claim("a", false); !ok {
		t.Fatal("claim")
	}
	_, release := hub.attach("a")
	if _, ok := hub.claim("b", false); ok {
		t.Fatal("claimed while the editor's page is connected")
	}
	release()
	// Killed without closing: free once its connection has been gone a moment, well
	// before the 10 s a page gets to load and connect.
	if _, ok := hub.claim("b", false); ok {
		t.Fatal("claimed the moment the editor's connection dropped (a reconnect would lose it)")
	}
	time.Sleep(dropWait + 100*time.Millisecond)
	if _, ok := hub.claim("b", false); !ok {
		t.Fatal("editor still held by a page whose connection dropped")
	}
	hub.release("b")
	if _, ok := hub.claim("a", false); !ok {
		t.Fatal("claim")
	}
	_, release = hub.attach("a")
	release()
	time.Sleep(80 * time.Millisecond) // past the grace period: a is gone
	if _, ok := hub.claim("b", false); !ok {
		t.Fatal("editor still held by a page that is gone")
	}
	if !hub.holdEditor("b") || hub.holdEditor("a") {
		t.Fatal("wrong page has the editor")
	}
	hub.release("b")
	if !hub.holdEditor("a") {
		t.Fatal("a page reconnecting while nobody has the editor should take it")
	}
}

// Events taken for a stream that broke are sent again (first) when the page reconnects.
func TestPageEventsRequeued(t *testing.T) {
	hub := newPageHub(time.Minute, nil)
	p, release := hub.attach("p")
	defer release()
	for i := range 3 {
		hub.publish("p", "run", i)
	}
	events := hub.drain(p)
	hub.requeue(p, events[1:]) // the first was sent, then the stream broke
	hub.publish("p", "run", 3)
	var got []string
	for _, e := range hub.drain(p) {
		got = append(got, string(e.data))
	}
	if strings.Join(got, ",") != "1,2,3" {
		t.Fatalf("got %v", got)
	}
}

// A page that connects again while its old stream is still there (the connection died without
// a word) gets everything from then on, and what the old one took but couldn't send.
func TestNewerStreamReplacesTheOld(t *testing.T) {
	var gone atomic.Int32
	hub := newPageHub(30*time.Millisecond, func(string) { gone.Add(1) })
	old, releaseOld := hub.attach("p")
	hub.publish("p", "run", 1)
	taken := hub.drain(old)
	st, release := hub.attach("p")
	select {
	case <-old.replaced:
	default:
		t.Fatal("the old stream wasn't told")
	}
	<-st.notify // as attach left it
	hub.publish("p", "run", 2)
	<-st.notify
	if got := hub.drain(old); len(got) != 0 {
		t.Fatalf("the old stream took %d events", len(got))
	}
	hub.requeue(old, taken)
	select {
	case <-st.notify:
	default:
		t.Fatal("nobody told the new stream about the events that came back")
	}
	if got := hub.drain(st); len(got) != 2 || string(got[0].data) != "1" {
		t.Fatalf("the new stream got %v", got)
	}
	releaseOld() // late: the page is still here
	time.Sleep(80 * time.Millisecond)
	if gone.Load() != 0 {
		t.Fatal("the page counts as gone while its new stream is open")
	}
	release()
	for deadline := time.Now().Add(5 * time.Second); gone.Load() != 1; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the page never left")
		}
	}
}

// What a page's broken connection couldn't carry arrives once it reconnects, through
// everything a request passes (the wrapper that logs answers once hid the error).
func TestEventsSurviveABrokenConnection(t *testing.T) {
	s, _ := newTestServer(t)
	ts := httptest.NewServer(s.handler)
	t.Cleanup(ts.Close)
	for i := range 20 {
		page := fmt.Sprintf("p%d", i)
		conn, err := net.Dial("tcp", ts.Listener.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		r, _ := http.NewRequest("GET", "http://"+host+"/api/v1/events?client="+page, nil)
		r.AddCookie(sessionCookieOf(s))
		if err := r.Write(conn); err != nil {
			t.Fatal(err)
		}
		(&eventStream{body: conn}).waitFor(t, "retry: 1000\n\n")
		s.pages.claim(page, true)
		_ = conn.(*net.TCPConn).SetLinger(0) // closing resets it, as a network that broke does
		conn.Close()
		s.pages.publish(page, "run", "output")
		s.pages.publish(page, "run", "result")
		stream := openEvents(t, s, ts, "?client="+page)
		stream.waitFor(t, "data: \"output\"\n\n")
		stream.waitFor(t, "data: \"result\"\n\n")
		stream.body.Close()
	}
}

// A page far behind loses output, never a run's result; a page that is gone gets nothing.
func TestPageQueueBudget(t *testing.T) {
	gone := 0
	hub := newPageHub(time.Minute, func(string) { gone++ })
	p, release := hub.attach("p")
	defer release()
	big := strings.Repeat("x", maxPageQueue/4)
	for range 6 {
		hub.publish("p", "run", api.PageRunEvent{Run: "r", RunEvent: api.RunEvent{Type: api.RunEventOutput, Data: big}})
	}
	hub.publish("p", "run", api.PageRunEvent{Run: "r", RunEvent: api.RunEvent{Type: api.RunEventResult}})
	events := hub.drain(p)
	if len(events) >= 7 || !strings.Contains(string(events[len(events)-1].data), `"result"`) {
		t.Fatalf("%d events, last %.60s", len(events), events[len(events)-1].data)
	}
	// The result says that some is missing, and the next run's nothing of the kind.
	ok := api.RunEvent{Type: api.RunEventResult, Result: &api.RunResult{Status: api.StatusSuccess}}
	for range 6 {
		hub.publish("p", "run", api.PageRunEvent{Run: "r2", RunEvent: api.RunEvent{Type: api.RunEventOutput, Data: big}})
	}
	hub.publish("p", "run", api.PageRunEvent{Run: "r2", RunEvent: ok})
	hub.publish("p", "run", api.PageRunEvent{Run: "r3", RunEvent: ok})
	events = hub.drain(p)
	missing, whole := string(events[len(events)-2].data), string(events[len(events)-1].data)
	if !strings.Contains(missing, `"output_limit_exceeded"`) || !strings.Contains(missing, "Part of the output is missing") {
		t.Fatalf("a run with output dropped: %s", missing)
	}
	if !strings.Contains(whole, `"success"`) || strings.Contains(whole, "missing") || ok.Result.Status != api.StatusSuccess {
		t.Fatalf("the run after it: %s", whole)
	}
	hub.publish("nobody", "taken", struct{}{})
	hub.mu.Lock()
	_, known := hub.pages["nobody"]
	hub.mu.Unlock()
	if known {
		t.Fatal("an event brought a page that isn't there into being")
	}
}
