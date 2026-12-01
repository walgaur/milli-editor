// Package sysinfo samples the machine milli runs on (CPU, memory), the size of the open
// folder and the programs it is running, for the status bar. Sampling only happens
// while someone is subscribed, and one sample is shared by every subscriber.
package sysinfo

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/shirou/gopsutil/v4/cpu"
	"github.com/shirou/gopsutil/v4/load"
	"github.com/shirou/gopsutil/v4/mem"

	"milli/internal/api"
	"milli/internal/process"
	"milli/internal/runner"
)

const (
	// Interval between samples while subscribed.
	Interval = 2 * time.Second
	// snapshotWindow is the CPU measuring window of a one-off Snapshot.
	snapshotWindow = 250 * time.Millisecond
)

// ActiveLister lists the compilers and programs running now.
type ActiveLister interface {
	Active() []*runner.ActiveProcess
}

// Sampler produces SystemStats.
type Sampler struct {
	root   func() string // folder whose size is measured
	active ActiveLister

	mu        sync.Mutex
	subs      map[chan api.SystemStats]struct{}
	stop      context.CancelFunc
	last      *api.SystemStats
	prevCPU   *cpu.TimesStat
	folder    *api.FolderStats
	folderAt  time.Time
	measuring bool
	prevRun   map[*runner.ActiveProcess]runSample
}

type runSample struct {
	cpu time.Duration
	at  time.Time
}

// NewSampler measures the size of root() and the processes of active.
func NewSampler(root func() string, active ActiveLister) *Sampler {
	return &Sampler{root: root, active: active, subs: map[chan api.SystemStats]struct{}{}, prevRun: map[*runner.ActiveProcess]runSample{}}
}

// Subscribe receives a sample every Interval (the first right away) until cancel is
// called. A slow subscriber misses samples rather than delaying others.
func (s *Sampler) Subscribe() (<-chan api.SystemStats, func()) {
	ch := make(chan api.SystemStats, 1)
	s.mu.Lock()
	s.subs[ch] = struct{}{}
	if s.stop == nil {
		ctx, cancel := context.WithCancel(context.Background())
		s.stop = cancel
		go s.loop(ctx)
	} else if s.last != nil {
		ch <- *s.last // a new tab gets the latest sample at once
	}
	s.mu.Unlock()

	var once sync.Once
	return ch, func() {
		once.Do(func() {
			s.mu.Lock()
			delete(s.subs, ch)
			if len(s.subs) == 0 && s.stop != nil {
				s.stop()
				s.stop = nil
			}
			s.mu.Unlock()
		})
	}
}

func (s *Sampler) loop(ctx context.Context) {
	ticker := time.NewTicker(Interval)
	defer ticker.Stop()
	if s.prevCPUEmpty() {
		s.cpuPercent() // baseline, so the first sample has a real CPU figure
		time.Sleep(snapshotWindow)
	}
	for {
		st := s.sample()
		s.mu.Lock()
		s.last = &st
		for ch := range s.subs {
			select {
			case ch <- st:
			default: // the subscriber hasn't read the previous one; skip
			}
		}
		s.mu.Unlock()
		select {
		case <-ctx.Done():
			s.mu.Lock()
			s.prevCPU = nil // stale by the next subscription
			s.prevRun = map[*runner.ActiveProcess]runSample{}
			s.mu.Unlock()
			return
		case <-ticker.C:
		}
	}
}

func (s *Sampler) prevCPUEmpty() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.prevCPU == nil
}

// Snapshot takes one sample now (measuring CPU over a short window if needed).
func (s *Sampler) Snapshot() api.SystemStats {
	s.mu.Lock()
	if s.stop != nil && s.last != nil { // sampling anyway: don't disturb its CPU window
		st := *s.last
		s.mu.Unlock()
		return st
	}
	s.mu.Unlock()
	if s.prevCPUEmpty() {
		s.cpuPercent()
		time.Sleep(snapshotWindow)
	}
	if root := s.root(); root != "" {
		s.mu.Lock()
		current := s.folder != nil && s.folder.Path == root
		s.mu.Unlock()
		if !current { // a one-off sample measures the folder right away
			st := folderSize(root, folderBudget)
			s.mu.Lock()
			s.folder, s.folderAt = &st, time.Now()
			s.mu.Unlock()
		}
	}
	return s.sample()
}

func (s *Sampler) sample() api.SystemStats {
	st := api.SystemStats{Time: time.Now().UnixMilli(), Runs: []api.RunUsage{}}
	st.CPU.Percent = s.cpuPercent()
	if n, err := cpu.Counts(true); err == nil {
		st.CPU.Cores = n
	}
	if avg, err := load.Avg(); err == nil && avg != nil {
		st.CPU.Load1 = &avg.Load1
	}
	if vm, err := mem.VirtualMemory(); err == nil {
		used := vm.Total - min(vm.Available, vm.Total)
		st.Memory = api.MemoryStats{Total: vm.Total, Used: used, Available: vm.Available}
		if vm.Total > 0 {
			st.Memory.Percent = round1(float64(used) / float64(vm.Total) * 100)
		}
	}
	st.Folder = s.folderStats()
	st.Runs = s.runs()
	return st
}

// cpuPercent is the busy share of all cores since the previous call.
func (s *Sampler) cpuPercent() float64 {
	times, err := cpu.Times(false)
	if err != nil || len(times) == 0 {
		return 0
	}
	now := times[0]
	s.mu.Lock()
	prev := s.prevCPU
	s.prevCPU = &now
	s.mu.Unlock()
	if prev == nil {
		return 0
	}
	busy := func(t *cpu.TimesStat) float64 {
		return t.User + t.System + t.Nice + t.Irq + t.Softirq + t.Steal
	}
	total := func(t *cpu.TimesStat) float64 { return busy(t) + t.Idle + t.Iowait }
	dt := total(&now) - total(prev)
	if dt <= 0 {
		return 0
	}
	return round1(clamp((busy(&now)-busy(prev))/dt*100, 0, 100))
}

// folderStats returns the open folder's size. It is measured in the background (at most
// every folderInterval, again at once when another folder was opened); until the first
// measurement of a folder finishes it reports nil.
func (s *Sampler) folderStats() *api.FolderStats {
	root := s.root()
	if root == "" {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	current := s.folder != nil && s.folder.Path == root
	if !s.measuring && (!current || time.Since(s.folderAt) >= folderInterval) {
		s.measuring = true
		go func() {
			st := folderSize(root, folderBudget)
			s.mu.Lock()
			s.folder, s.folderAt, s.measuring = &st, time.Now(), false
			s.mu.Unlock()
		}()
	}
	if !current {
		return nil
	}
	f := *s.folder
	return &f
}

// runs measures each running compiler/program; CPU % is over the time since its previous
// sample (or since it started).
func (s *Sampler) runs() []api.RunUsage {
	out := []api.RunUsage{}
	if s.active == nil {
		return out
	}
	now := time.Now()
	seen := map[*runner.ActiveProcess]runSample{}
	for _, a := range s.active.Active() {
		u, err := a.Usage()
		if errors.Is(err, process.ErrFinished) {
			continue
		}
		r := api.RunUsage{File: a.File, Phase: a.Phase, MemoryLimitBytes: a.MemoryLimitBytes, ElapsedMs: now.Sub(a.Started).Milliseconds()}
		if err == nil {
			r.MemoryBytes = u.MemoryBytes
			s.mu.Lock()
			prev, ok := s.prevRun[a]
			s.mu.Unlock()
			if !ok {
				prev = runSample{at: a.Started}
			}
			if wall := now.Sub(prev.at); wall > 0 {
				r.CPUPercent = round1(max(0, float64(u.CPUTime-prev.cpu)/float64(wall)*100))
			}
			seen[a] = runSample{cpu: u.CPUTime, at: now}
		}
		out = append(out, r)
	}
	s.mu.Lock()
	s.prevRun = seen // forget finished processes
	s.mu.Unlock()
	return out
}

func round1(v float64) float64 { return float64(int64(v*10+0.5)) / 10 }

func clamp(v, lo, hi float64) float64 { return min(max(v, lo), hi) }
