package runner

import (
	"context"
	"errors"
	"slices"
	"sync"
	"time"
)

// Run limits: per browser tab (client), and for the whole server.
const (
	MaxRunsPerClient = 7
	MaxRuns          = 20
)

// Errors returned by Admit and StopRun.
var (
	ErrTooManyClientRuns = errors.New("7 programs are already running in this tab. Stop one to run another")
	ErrTooManyRuns       = errors.New("20 programs are already running on this machine. Stop one to run another")
)

// RunInfo describes a streamed run in progress (for the shared "running" list).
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

type registeredRun struct {
	info   RunInfo
	cancel context.CancelFunc
}

// registry tracks streamed runs, admission counts and subscribers to changes.
type registry struct {
	mu       sync.Mutex
	runs     map[string]*registeredRun
	admitted map[string]int // client → runs admitted and not yet released
	total    int
	subs     map[chan struct{}]struct{}
}

// Admit reserves a run slot for client (a browser tab id; "" counts only toward the total).
// Call release once the run has ended.
func (r *Runner) Admit(client string) (release func(), err error) {
	g := &r.reg
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.admitted == nil {
		g.admitted = map[string]int{}
	}
	if client != "" && g.admitted[client] >= MaxRunsPerClient {
		return nil, ErrTooManyClientRuns
	}
	if g.total >= MaxRuns {
		return nil, ErrTooManyRuns
	}
	g.admitted[client]++
	g.total++
	var once sync.Once
	return func() {
		once.Do(func() {
			g.mu.Lock()
			defer g.mu.Unlock()
			if g.admitted[client]--; g.admitted[client] <= 0 {
				delete(g.admitted, client)
			}
			g.total--
		})
	}, nil
}

// Runs lists the streamed runs in progress, oldest first.
func (r *Runner) Runs() []RunInfo {
	g := &r.reg
	g.mu.Lock()
	defer g.mu.Unlock()
	out := make([]RunInfo, 0, len(g.runs))
	for _, run := range g.runs {
		out = append(out, run.info)
	}
	slices.SortFunc(out, func(a, b RunInfo) int { return a.Started.Compare(b.Started) })
	return out
}

// StopRun stops a streamed run (from any browser tab); its stream ends with "stopped".
func (r *Runner) StopRun(id string) error {
	g := &r.reg
	g.mu.Lock()
	run, ok := g.runs[id]
	g.mu.Unlock()
	if !ok {
		return ErrRunNotFound
	}
	run.cancel()
	return nil
}

// StopClient stops every run a browser tab started (the tab was closed or reloaded).
func (r *Runner) StopClient(client string) {
	g := &r.reg
	g.mu.Lock()
	var cancels []context.CancelFunc
	for _, run := range g.runs {
		if run.info.Client == client {
			cancels = append(cancels, run.cancel)
		}
	}
	g.mu.Unlock()
	for _, cancel := range cancels {
		cancel()
	}
}

// RunChanges signals (coalesced) whenever a run starts or ends.
func (r *Runner) RunChanges() (<-chan struct{}, func()) {
	g := &r.reg
	ch := make(chan struct{}, 1)
	g.mu.Lock()
	if g.subs == nil {
		g.subs = map[chan struct{}]struct{}{}
	}
	g.subs[ch] = struct{}{}
	g.mu.Unlock()
	return ch, func() {
		g.mu.Lock()
		delete(g.subs, ch)
		g.mu.Unlock()
	}
}

func (g *registry) add(info RunInfo, cancel context.CancelFunc) {
	g.mu.Lock()
	if g.runs == nil {
		g.runs = map[string]*registeredRun{}
	}
	g.runs[info.ID] = &registeredRun{info: info, cancel: cancel}
	g.notifyLocked()
	g.mu.Unlock()
}

func (g *registry) remove(id string) {
	g.mu.Lock()
	delete(g.runs, id)
	g.notifyLocked()
	g.mu.Unlock()
}

func (g *registry) notifyLocked() {
	for ch := range g.subs {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
}
