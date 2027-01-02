package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"milli/internal/api"
)

// Console input reaches an interactive run; errors map to their API codes.
func TestRunStdinAPI(t *testing.T) {
	s, _ := newTestServer(t)
	tests := []struct {
		path, body string
		status     int
		code       api.ErrorCode
	}{
		{"/api/v1/run/r1/stdin", `{"data":"x\n"}`, http.StatusNoContent, ""},
		{"/api/v1/run/nope/stdin", `{"data":"x"}`, http.StatusNotFound, api.CodeRunNotFound},
		{"/api/v1/run/r1/stdin", `{"data":"","eof":true}`, http.StatusConflict, api.CodeStdinClosed},
		{"/api/v1/run/r1/stdin", `{"bogus":1}`, http.StatusBadRequest, api.CodeBadRequest},
	}
	for _, tt := range tests {
		rec := do(t, s, req{method: "POST", path: tt.path, body: tt.body})
		if rec.Code != tt.status || (tt.code != "" && errCode(t, rec) != tt.code) {
			t.Fatalf("%s %s: %d %s", tt.path, tt.body, rec.Code, rec.Body)
		}
	}
	if rec := do(t, s, req{method: "POST", path: "/api/v1/run/start", body: `{}`, noCookie: true}); rec.Code != http.StatusUnauthorized {
		t.Fatalf("run without cookie: %d", rec.Code)
	}
}

func TestRunStartAndPageEvents(t *testing.T) {
	s, _ := newTestServer(t)
	srv := httptest.NewServer(s.handler)
	defer srv.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	open := func(path string) *http.Response {
		t.Helper()
		r, _ := http.NewRequestWithContext(ctx, "GET", srv.URL+path, nil)
		r.Host = host
		r.AddCookie(sessionCookieOf(s))
		res, err := http.DefaultClient.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	// The page connects its event stream, then starts a run.
	events := open("/api/v1/events?client=page-1")
	defer events.Body.Close()

	if rec := do(t, s, req{method: "POST", path: "/api/v1/run/start", body: `{"fileName":"a.py","language":"python","content":"","stdin":""}`}); rec.Code != http.StatusBadRequest {
		t.Fatalf("start without client: %d", rec.Code)
	}
	rec := do(t, s, req{method: "POST", path: "/api/v1/run/start", body: `{"fileName":"a.py","language":"python","content":"","stdin":"","client":"page-1","path":"x/a.py"}`})
	var started api.RunStarted
	if err := json.Unmarshal(rec.Body.Bytes(), &started); err != nil || rec.Code != http.StatusAccepted || started.ID == "" {
		t.Fatalf("start: %d %s", rec.Code, rec.Body)
	}

	// Its events arrive as named "run" events carrying the run id.
	buf := make([]byte, 8192)
	var got string
	deadline := time.Now().Add(3 * time.Second)
	for !strings.Contains(got, `"type":"result"`) && time.Now().Before(deadline) {
		n, err := events.Body.Read(buf)
		if err != nil {
			t.Fatalf("stream: %v (got %q)", err, got)
		}
		got += string(buf[:n])
	}
	if !strings.Contains(got, "event: run\ndata: {\"run\":\""+started.ID+"\"") || !strings.Contains(got, `"data":"ran a.py"`) {
		t.Fatalf("events = %q", got)
	}
}

type countingRunner struct {
	fakeRunner
	mu      sync.Mutex
	stopped []string
}

func (c *countingRunner) StopClient(client string) {
	c.mu.Lock()
	c.stopped = append(c.stopped, client)
	c.mu.Unlock()
}

func TestGonePageStopsItsRuns(t *testing.T) {
	cr := &countingRunner{}
	hub := newPageHub(50*time.Millisecond, cr.StopClient)
	_, release := hub.attach("p1")
	hub.publish("p1", "run", map[string]int{"x": 1})
	time.Sleep(120 * time.Millisecond)
	cr.mu.Lock()
	if len(cr.stopped) != 0 {
		t.Fatal("stopped while connected")
	}
	cr.mu.Unlock()
	release()
	// A quick reconnect keeps it.
	_, release2 := hub.attach("p1")
	time.Sleep(120 * time.Millisecond)
	cr.mu.Lock()
	if len(cr.stopped) != 0 {
		t.Fatal("stopped despite reconnecting")
	}
	cr.mu.Unlock()
	release2()
	time.Sleep(150 * time.Millisecond)
	stopped := func() []string {
		cr.mu.Lock()
		defer cr.mu.Unlock()
		return append([]string(nil), cr.stopped...)
	}
	if got := stopped(); len(got) != 1 || got[0] != "p1" {
		t.Fatalf("stopped = %v", got)
	}
	// A page that started a run but never connects is gone too.
	hub.expect("p2")
	time.Sleep(150 * time.Millisecond)
	if got := stopped(); len(got) != 2 || got[1] != "p2" {
		t.Fatalf("never-connected page kept: %v", got)
	}
}
