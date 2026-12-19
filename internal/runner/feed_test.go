package runner

import (
	"context"
	"testing"
	"time"

	"milli/internal/api"
)

func TestFeed(t *testing.T) {
	requireToolchain(t, "python")
	r := newTestRunner(t, func(s *api.Settings) { s.Limits.MemoryLimitMB = 512 })
	feed := r.Feed()
	lists, cancel := feed.Subscribe()
	defer cancel()
	if l := <-lists; len(l.Runs) != 0 {
		t.Fatalf("first list = %+v", l)
	}

	result := make(chan *api.RunResult, 1)
	_, err := r.Start(context.Background(), Request{
		FileName: "spin.py",
		Content:  "import time\nt = time.time()\nwhile time.time() - t < 30: pass\n",
		Path:     "dsa/spin.py",
		Folder:   "/home/me/code",
		Client:   "tab-1",
	}, func(e api.RunEvent) {
		if e.Type == api.RunEventResult {
			result <- e.Result
		}
	})
	if err != nil {
		t.Fatal(err)
	}

	// The start is sent right away, not on the next tick (allowing a loaded machine most of
	// the interval).
	select {
	case l := <-lists:
		if len(l.Runs) != 1 || l.Runs[0].Path != "dsa/spin.py" || l.Runs[0].Folder != "/home/me/code" || l.Runs[0].Client != "tab-1" {
			t.Fatalf("run list = %+v", l)
		}
	case <-time.After(FeedInterval * 9 / 10):
		t.Fatal("the new run wasn't sent")
	}

	// Usage arrives with the periodic updates; asking for a snapshot meanwhile (as the
	// tray does) gives the same list and doesn't disturb the CPU measurement. The program
	// spins, so it has a good share of a core even on a busy machine.
	var run api.RunInfo
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		_ = feed.Snapshot()
		l := <-lists
		if len(l.Runs) == 1 && l.Runs[0].Phase == api.PhaseRunning && l.Runs[0].MemoryBytes > 0 && l.Runs[0].CPUPercent > 10 {
			run = l.Runs[0]
			break
		}
	}
	if run.ID == "" || run.MemoryLimitBytes != 512<<20 || run.StartedAt <= 0 {
		t.Fatalf("run = %+v", run)
	}
	if snap := feed.Snapshot(); len(snap.Runs) != 1 || snap.Runs[0].ID != run.ID {
		t.Fatalf("snapshot = %+v", snap)
	}

	// Stopping it (as another tab would) ends the run as stopped, and the list empties.
	if err := r.StopRun(run.ID); err != nil {
		t.Fatal(err)
	}
	select {
	case res := <-result:
		if res.Status != api.StatusStopped {
			t.Fatalf("result = %+v", res)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("StopRun didn't stop the run")
	}
	r.Wait(context.Background())
	if l := feed.Snapshot(); len(l.Runs) != 0 {
		t.Fatalf("after stop: %+v", l)
	}
	if err := r.StopRun(run.ID); err == nil {
		t.Fatal("stopping a finished run succeeded")
	}
}
