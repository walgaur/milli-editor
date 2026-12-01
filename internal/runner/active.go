package runner

import (
	"sync"
	"time"

	"milli/internal/process"
)

// ActiveProcess is a compiler or program running now, with a probe for its resource use.
type ActiveProcess struct {
	RunID            string // the streamed run it belongs to ("" for buffered runs)
	File             string // source file name
	Phase            string // api.PhaseCompiling or api.PhaseRunning
	Started          time.Time
	MemoryLimitBytes int64 // 0 = none
	probe            func() (process.Usage, error)
}

// Usage measures the process tree now (process.ErrFinished once it ended).
func (a *ActiveProcess) Usage() (process.Usage, error) { return a.probe() }

type activeSet struct {
	mu    sync.Mutex
	procs map[*ActiveProcess]struct{}
}

// Active lists the compilers and programs running now (all runs, oldest first).
func (r *Runner) Active() []*ActiveProcess {
	r.active.mu.Lock()
	defer r.active.mu.Unlock()
	out := make([]*ActiveProcess, 0, len(r.active.procs))
	for p := range r.active.procs {
		out = append(out, p)
	}
	for i := 1; i < len(out); i++ { // few entries: insertion sort by start time
		for j := i; j > 0 && out[j].Started.Before(out[j-1].Started); j-- {
			out[j], out[j-1] = out[j-1], out[j]
		}
	}
	return out
}

// track returns a process.Spec Watch hook that lists the process as active once it has
// started, and a func to call when it's done.
func (r *Runner) track(runID, file, phase string, memLimit int64) (watch func(func() (process.Usage, error)), done func()) {
	a := &ActiveProcess{RunID: runID, File: file, Phase: phase, MemoryLimitBytes: memLimit}
	watch = func(probe func() (process.Usage, error)) {
		a.probe, a.Started = probe, time.Now()
		r.active.mu.Lock()
		if r.active.procs == nil {
			r.active.procs = map[*ActiveProcess]struct{}{}
		}
		r.active.procs[a] = struct{}{}
		r.active.mu.Unlock()
	}
	done = func() {
		r.active.mu.Lock()
		delete(r.active.procs, a)
		r.active.mu.Unlock()
	}
	return watch, done
}
