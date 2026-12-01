package sysinfo

import (
	"context"
	"errors"
	"sync"
	"time"

	"milli/internal/api"
	"milli/internal/process"
	"milli/internal/runner"
)

// RunSource is the runner: its runs in progress, their processes, and change signals.
type RunSource interface {
	Runs() []runner.RunInfo
	Active() []*runner.ActiveProcess
	RunChanges() (<-chan struct{}, func())
}

// RunsFeed reports every run in progress (from every browser tab) with its CPU and memory
// use. Subscribers get the list when a run starts or ends, and every Interval while any
// run is going (for the usage numbers).
type RunsFeed struct {
	src RunSource

	mu      sync.Mutex
	subs    map[chan api.RunList]struct{}
	stop    context.CancelFunc
	last    *api.RunList
	prevCPU map[*runner.ActiveProcess]cpuSample
}

type cpuSample struct {
	cpu time.Duration
	at  time.Time
}

// NewRunsFeed reports the runs of src.
func NewRunsFeed(src RunSource) *RunsFeed {
	return &RunsFeed{src: src, subs: map[chan api.RunList]struct{}{}, prevCPU: map[*runner.ActiveProcess]cpuSample{}}
}

// Snapshot lists the runs now.
func (f *RunsFeed) Snapshot() api.RunList { return f.list() }

// Subscribe receives the run list right away and then on every change (see RunsFeed).
func (f *RunsFeed) Subscribe() (<-chan api.RunList, func()) {
	ch := make(chan api.RunList, 1)
	f.mu.Lock()
	f.subs[ch] = struct{}{}
	if f.stop == nil {
		ctx, cancel := context.WithCancel(context.Background())
		f.stop = cancel
		go f.loop(ctx)
	} else if f.last != nil {
		ch <- *f.last
	}
	f.mu.Unlock()

	var once sync.Once
	return ch, func() {
		once.Do(func() {
			f.mu.Lock()
			delete(f.subs, ch)
			if len(f.subs) == 0 && f.stop != nil {
				f.stop()
				f.stop = nil
			}
			f.mu.Unlock()
		})
	}
}

func (f *RunsFeed) loop(ctx context.Context) {
	changes, unsubscribe := f.src.RunChanges()
	defer unsubscribe()
	ticker := time.NewTicker(Interval)
	defer ticker.Stop()
	f.publish(f.list())
	for {
		select {
		case <-ctx.Done():
			return
		case <-changes:
		case <-ticker.C:
			f.mu.Lock()
			idle := f.last != nil && len(f.last.Runs) == 0
			f.mu.Unlock()
			if idle {
				continue // nothing running: nothing to refresh
			}
		}
		f.publish(f.list())
	}
}

func (f *RunsFeed) publish(l api.RunList) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.last = &l
	for ch := range f.subs {
		select {
		case ch <- l:
		default: // the subscriber hasn't read the previous list
			select {
			case <-ch: // replace it with the newer one
			default:
			}
			select {
			case ch <- l:
			default:
			}
		}
	}
}

// list builds the run list, measuring each run's compiler or program. CPU % is over the
// time since the previous measurement (or since the process started).
func (f *RunsFeed) list() api.RunList {
	now := time.Now()
	procs := map[string][]*runner.ActiveProcess{}
	for _, a := range f.src.Active() {
		if a.RunID != "" {
			procs[a.RunID] = append(procs[a.RunID], a)
		}
	}
	out := api.RunList{Now: now.UnixMilli(), Runs: []api.RunInfo{}}
	seen := map[*runner.ActiveProcess]cpuSample{}
	for _, r := range f.src.Runs() {
		info := api.RunInfo{
			ID:          r.ID,
			File:        r.File,
			Path:        r.Path,
			Folder:      r.Folder,
			Client:      r.Client,
			StartedAt:   r.Started.UnixMilli(),
			Interactive: r.Interactive,
			Cases:       r.Cases,
		}
		for _, a := range procs[r.ID] {
			info.Phase = a.Phase
			info.MemoryLimitBytes = max(info.MemoryLimitBytes, a.MemoryLimitBytes)
			u, err := a.Usage()
			if errors.Is(err, process.ErrFinished) || err != nil {
				continue
			}
			info.MemoryBytes += u.MemoryBytes
			f.mu.Lock()
			prev, ok := f.prevCPU[a]
			f.mu.Unlock()
			if !ok {
				prev = cpuSample{at: a.Started}
			}
			if wall := now.Sub(prev.at); wall > 0 {
				info.CPUPercent += round1(max(0, float64(u.CPUTime-prev.cpu)/float64(wall)*100))
			}
			seen[a] = cpuSample{cpu: u.CPUTime, at: now}
		}
		out.Runs = append(out.Runs, info)
	}
	f.mu.Lock()
	f.prevCPU = seen // forget finished processes
	f.mu.Unlock()
	return out
}
