package sysinfo

import (
	"context"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"milli/internal/api"
	"milli/internal/language"
	"milli/internal/process"
	"milli/internal/runner"
	"milli/internal/settings"
	"milli/internal/toolchain"
)

type staticSettings struct{ st api.Settings }

func (s staticSettings) Settings() (api.Settings, error) { return s.st, nil }

func TestRunsFeed(t *testing.T) {
	if _, err := exec.LookPath("python3"); err != nil {
		t.Skip("python3 not installed")
	}
	langs := language.MustDefault()
	st := settings.Defaults(langs.DefaultFlags())
	st.Limits.MemoryLimitMB = 512
	r, err := runner.New(runner.Config{
		Languages: langs,
		Detector:  toolchain.NewDetector(time.Minute),
		Settings:  staticSettings{st},
		Process:   process.NewRunner(),
		TempRoot:  filepath.Join(t.TempDir(), "runs"),
	})
	if err != nil {
		t.Fatal(err)
	}
	feed := NewRunsFeed(r)
	lists, cancel := feed.Subscribe()
	defer cancel()
	if l := <-lists; len(l.Runs) != 0 {
		t.Fatalf("first list = %+v", l)
	}

	var result *api.RunResult
	done := make(chan struct{})
	go func() {
		defer close(done)
		r.RunStream(context.Background(), runner.Request{
			FileName: "spin.py",
			Content:  "import time\nt = time.time()\nwhile time.time() - t < 30: pass\n",
			Path:     "dsa/spin.py",
			Folder:   "/home/me/code",
			Client:   "tab-1",
		}, func(e api.RunEvent) {
			if e.Type == api.RunEventResult {
				result = e.Result
			}
		})
	}()

	// The start is pushed right away (not on the next tick).
	select {
	case l := <-lists:
		if len(l.Runs) != 1 || l.Runs[0].Path != "dsa/spin.py" || l.Runs[0].Folder != "/home/me/code" || l.Runs[0].Client != "tab-1" {
			t.Fatalf("run list = %+v", l)
		}
	case <-time.After(time.Second):
		t.Fatal("the new run wasn't pushed")
	}

	// Usage arrives with the periodic updates.
	var run api.RunInfo
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		l := <-lists
		if len(l.Runs) == 1 && l.Runs[0].Phase == api.PhaseRunning && l.Runs[0].MemoryBytes > 0 && l.Runs[0].CPUPercent > 30 {
			run = l.Runs[0]
			break
		}
	}
	if run.ID == "" || run.MemoryLimitBytes != 512<<20 || run.StartedAt <= 0 {
		t.Fatalf("run = %+v", run)
	}

	// Stopping it (as another tab would) ends the run as stopped, and the list empties.
	if err := r.StopRun(run.ID); err != nil {
		t.Fatal(err)
	}
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("StopRun didn't stop the run")
	}
	if result == nil || result.Status != api.StatusStopped {
		t.Fatalf("result = %+v", result)
	}
	if l := feed.Snapshot(); len(l.Runs) != 0 {
		t.Fatalf("after stop: %+v", l)
	}
	if err := r.StopRun(run.ID); err == nil {
		t.Fatal("stopping a finished run succeeded")
	}
}
