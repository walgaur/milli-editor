package runner

import (
	"context"
	"errors"
	"strconv"
	"time"

	"milli/internal/api"
	"testing"
)

// Runs are admitted one at a time per browser tab, and a few in total.
func TestRunLimits(t *testing.T) {
	var table runTable
	add := func(id, client string) error {
		return table.add(&run{info: RunInfo{ID: id, Client: client}, cancel: func() {}})
	}
	for i := range MaxRunsPerClient {
		if err := add("a"+strconv.Itoa(i), "a"); err != nil {
			t.Fatal(err)
		}
	}
	if err := add("a-extra", "a"); !errors.Is(err, ErrTooManyClientRuns) {
		t.Fatalf("one more in a tab: %v", err)
	}
	table.remove("a0")
	table.remove("a0") // gone already: no effect
	if err := add("a-again", "a"); err != nil {
		t.Fatalf("after one ended: %v", err)
	}
	// The server-wide cap counts every tab.
	for i := MaxRunsPerClient; i < MaxRuns; i++ {
		if err := add("b"+strconv.Itoa(i), "tab"+strconv.Itoa(i/MaxRunsPerClient)); err != nil {
			t.Fatalf("run %d: %v", i+1, err)
		}
	}
	if err := add("z", "z"); !errors.Is(err, ErrTooManyRuns) {
		t.Fatalf("one more in total: %v", err)
	}
	for _, rn := range table.snapshot() {
		table.remove(rn.info.ID)
	}
	if len(table.runs) != 0 || len(table.byClient) != 0 {
		t.Fatalf("leaked: runs=%d byClient=%v", len(table.runs), table.byClient)
	}
}

// Stop and then Run at once: the new run waits for the stopped one to be gone, instead of
// being refused. One that isn't stopped still refuses it.
func TestStartWaitsForAStoppedRun(t *testing.T) {
	var table runTable
	one := func(id string) *run { return &run{info: RunInfo{ID: id, Client: "a"}, cancel: func() {}} }
	if err := table.add(one("first")); err != nil {
		t.Fatal(err)
	}
	time.AfterFunc(100*time.Millisecond, func() { table.remove("first") })
	if err := table.addWhenFree(context.Background(), one("second"), 10*time.Second); err != nil {
		t.Fatalf("the first ended meanwhile: %v", err)
	}
	if err := table.addWhenFree(context.Background(), one("third"), 50*time.Millisecond); !errors.Is(err, ErrTooManyClientRuns) {
		t.Fatalf("the second is still running: %v", err)
	}
}

// A run can be stopped and given input as soon as Start returns (it is registered before).
func TestStartRegistersBeforeReturning(t *testing.T) {
	requireToolchain(t, "python")
	r := newTestRunner(t, nil)
	result := make(chan api.RunStatus, 1)
	id, err := r.Start(context.Background(), Request{FileName: "wait.py", Content: "input()\n", Interactive: true, Client: "c"},
		func(e api.RunEvent) {
			if e.Type == api.RunEventResult {
				result <- e.Result.Status
			}
		})
	if err != nil {
		t.Fatal(err)
	}
	if err := r.WriteStdin(id, "", false); err != nil {
		t.Fatalf("input right after Start: %v", err)
	}
	if err := r.StopRun(id); err != nil {
		t.Fatalf("stop right after Start: %v", err)
	}
	if got := <-result; got != api.StatusStopped {
		t.Fatalf("status %q", got)
	}
	r.Wait(context.Background())
	if _, err := r.Start(context.Background(), Request{FileName: "x.py", Client: "c"}, func(api.RunEvent) {}); err != nil {
		t.Fatalf("the slot wasn't freed: %v", err)
	}
	r.Wait(context.Background())
}
