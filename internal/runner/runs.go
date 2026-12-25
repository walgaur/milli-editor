package runner

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"slices"
	"sync"
	"time"

	"milli/internal/api"
	"milli/internal/process"
)

// Run limits: per browser tab (client), and for the whole server. A tab runs one program
// at a time. The server's limit is only a backstop: one page at a time has the editor, but
// runs of a page that's gone may still be ending.
const (
	MaxRunsPerClient = 1
	MaxRuns          = 20
)

// slotWait is how long Start waits for a tab's stopped program to be gone: Stop and then
// Run at once are two requests, and the old program's processes take a moment to end.
const slotWait = 3 * time.Second

// Errors returned by Start.
var (
	ErrTooManyClientRuns = errors.New("another program is still running. Stop it to run this one")
	ErrTooManyRuns       = fmt.Errorf("%d programs are already running on this machine. Stop one to run another", MaxRuns)
)

// RunInfo describes a run in progress (for the list of running programs).
type RunInfo struct {
	ID          string
	File        string // source file name
	Path        string // workspace-relative path ("" if unknown)
	Folder      string // the open folder when the run started
	Client      string // the browser tab that started it
	Started     time.Time
	Interactive bool
	Cases       int // test cases in a test case run
}

// ActiveProcess is a run's compiler or program running now, with a probe for its use.
type ActiveProcess struct {
	Phase            string // api.PhaseCompiling or api.PhaseRunning
	Started          time.Time
	MemoryLimitBytes int64 // 0 = none
	probe            func() (process.Usage, error)
}

// Usage measures the process tree now (process.ErrFinished once it ended).
func (a *ActiveProcess) Usage() (process.Usage, error) { return a.probe() }

// run is a run started with Start: everything Milli keeps about it while it lasts.
type run struct {
	info   RunInfo
	cancel context.CancelFunc
	input  *inputQueue      // console input (interactive runs)
	procs  []*ActiveProcess // its compiler or program running now
}

// runTable holds the runs in progress and how many each browser tab has.
type runTable struct {
	mu       sync.Mutex
	runs     map[string]*run
	byClient map[string]int
	changed  chan struct{} // signalled (coalesced) when a run starts or ends
	freed    chan struct{} // closed when a run ends (then a new one is made)
}

// Start admits and registers a run and starts it in the background; ctx bounds it (and
// cancelling ctx stops it). It returns the run's id at once: the run can be stopped
// (StopRun) and fed input (WriteStdin) as soon as Start returns. emit gets the run's
// events in order, never concurrently: "started" (with the id), phase changes, output as
// the program produces it, and the "result" last (whose output fields are empty).
func (r *Runner) Start(ctx context.Context, req Request, emit func(api.RunEvent)) (string, error) {
	id := newRunID()
	ctx, cancel := context.WithCancel(ctx)
	rn := &run{
		info: RunInfo{
			ID:          id,
			File:        req.FileName,
			Path:        req.Path,
			Folder:      req.Folder,
			Client:      req.Client,
			Started:     time.Now(),
			Interactive: req.Interactive,
			Cases:       len(req.Cases),
		},
		cancel: cancel,
	}
	if req.Interactive {
		rn.input = newInputQueue()
		req.StdinStream = rn.input
	}
	req.id = id
	if err := r.runs.addWhenFree(ctx, rn, slotWait); err != nil {
		cancel()
		return "", err
	}
	r.bg.Add(1)
	go func() {
		defer r.bg.Done()
		defer cancel()
		defer r.runs.remove(id)
		if rn.input != nil {
			defer rn.input.finish() // unblocks the stdin copier once the program is gone
		}
		emit(api.RunEvent{Type: api.RunEventStarted, ID: id})
		obs := newEventObserver(func(events []api.RunEvent) {
			for _, e := range events {
				emit(e)
			}
		})
		res := r.Run(ctx, req, obs)
		obs.close()
		// Out of the list (and its input refused) before anyone hears it ended.
		r.runs.remove(id)
		emit(api.RunEvent{Type: api.RunEventResult, Result: &res})
	}()
	return id, nil
}

// Wait waits for the runs started with Start to end (cancel their context first), or
// until ctx ends.
func (r *Runner) Wait(ctx context.Context) {
	done := make(chan struct{})
	go func() {
		r.bg.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-ctx.Done():
	}
}

// StopRun stops a run (from any browser tab); it ends with the status "stopped".
func (r *Runner) StopRun(id string) error {
	r.runs.mu.Lock()
	rn, ok := r.runs.runs[id]
	r.runs.mu.Unlock()
	if !ok {
		return ErrRunNotFound
	}
	rn.cancel()
	return nil
}

// StopClient stops every run a browser tab started (the tab was closed or reloaded).
func (r *Runner) StopClient(client string) {
	r.runs.mu.Lock()
	var cancels []context.CancelFunc
	for _, rn := range r.runs.runs {
		if rn.info.Client == client {
			cancels = append(cancels, rn.cancel)
		}
	}
	r.runs.mu.Unlock()
	for _, cancel := range cancels {
		cancel()
	}
}

// WriteStdin queues console input for an interactive run; eof closes its stdin after it.
func (r *Runner) WriteStdin(id, data string, eof bool) error {
	r.runs.mu.Lock()
	rn, ok := r.runs.runs[id]
	r.runs.mu.Unlock()
	if !ok || rn.input == nil {
		return ErrRunNotFound
	}
	return rn.input.write(data, eof)
}

// snapshot lists the runs in progress, oldest first, each with its running processes.
func (t *runTable) snapshot() []run {
	t.mu.Lock()
	defer t.mu.Unlock()
	out := make([]run, 0, len(t.runs))
	for _, rn := range t.runs {
		out = append(out, run{info: rn.info, procs: slices.Clone(rn.procs)})
	}
	slices.SortFunc(out, func(a, b run) int { return a.info.Started.Compare(b.info.Started) })
	return out
}

// changes returns the channel signalled when a run starts or ends.
func (t *runTable) changes() <-chan struct{} {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.changed == nil {
		t.changed = make(chan struct{}, 1)
	}
	return t.changed
}

func (t *runTable) add(rn *run) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.runs == nil {
		t.runs, t.byClient = map[string]*run{}, map[string]int{}
	}
	client := rn.info.Client
	if client != "" && t.byClient[client] >= MaxRunsPerClient {
		return ErrTooManyClientRuns
	}
	if len(t.runs) >= MaxRuns {
		return ErrTooManyRuns
	}
	t.runs[rn.info.ID] = rn
	t.byClient[client]++
	t.notifyLocked()
	return nil
}

// addWhenFree is add, waiting up to wait for a run to end when there's no room.
func (t *runTable) addWhenFree(ctx context.Context, rn *run, wait time.Duration) error {
	timeout := time.NewTimer(wait)
	defer timeout.Stop()
	for {
		freed := t.nextFreed() // before trying: a run ending in between isn't missed
		err := t.add(rn)
		if err == nil {
			return nil
		}
		select {
		case <-freed:
		case <-timeout.C:
			return err
		case <-ctx.Done():
			return err
		}
	}
}

// nextFreed returns a channel closed when the next run ends.
func (t *runTable) nextFreed() <-chan struct{} {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.freed == nil {
		t.freed = make(chan struct{})
	}
	return t.freed
}

func (t *runTable) remove(id string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	rn, ok := t.runs[id]
	if !ok {
		return
	}
	delete(t.runs, id)
	if t.byClient[rn.info.Client]--; t.byClient[rn.info.Client] <= 0 {
		delete(t.byClient, rn.info.Client)
	}
	if t.freed != nil {
		close(t.freed)
		t.freed = nil
	}
	t.notifyLocked()
}

func (t *runTable) notifyLocked() {
	if t.changed == nil {
		t.changed = make(chan struct{}, 1)
	}
	select {
	case t.changed <- struct{}{}:
	default:
	}
}

// track returns a process.Spec Watch hook that lists a run's compiler or program as
// running once it has started, and a func to call when it's done. Runs not started with
// Start aren't listed.
func (r *Runner) track(runID, phase string, memLimit int64) (watch func(func() (process.Usage, error)), done func()) {
	a := &ActiveProcess{Phase: phase, MemoryLimitBytes: memLimit}
	t := &r.runs
	watch = func(probe func() (process.Usage, error)) {
		a.probe, a.Started = probe, time.Now()
		t.mu.Lock()
		if rn, ok := t.runs[runID]; ok {
			rn.procs = append(rn.procs, a)
		}
		t.mu.Unlock()
	}
	done = func() {
		t.mu.Lock()
		if rn, ok := t.runs[runID]; ok {
			rn.procs = slices.DeleteFunc(rn.procs, func(p *ActiveProcess) bool { return p == a })
		}
		t.mu.Unlock()
	}
	return watch, done
}

// newRunID returns a random run id.
func newRunID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}
