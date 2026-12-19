// Package sysinfo samples the machine Milli runs on (CPU, memory) and the size of the open
// folder, for the status bar. Sampling happens only while someone is subscribed, and one
// sample is shared by every subscriber.
package sysinfo

import (
	"context"
	"runtime"
	"sync"
	"time"

	"milli/internal/api"
	"milli/internal/pubsub"
)

const (
	// Interval between samples while subscribed.
	Interval = 2 * time.Second
	// firstWindow is how long the first sample measures CPU over (later ones measure
	// since the previous sample).
	firstWindow = 250 * time.Millisecond
)

// Sampler produces SystemStats.
type Sampler struct {
	root    func() string                       // folder whose size is measured
	changes func() (<-chan api.FSEvent, func()) // changes in it (nil: none known)
	pub     *pubsub.Latest[api.SystemStats]

	mu         sync.Mutex
	folder     *api.FolderStats
	folderAt   time.Time
	folderTook time.Duration // how long the last measurement took
	dirty      bool          // files changed since the folder was measured
	measuring  bool
}

// NewSampler measures the machine and the size of root(). changes, if not nil, tells of
// changes in that folder, so its size is measured again when files change rather than all
// the time.
func NewSampler(root func() string, changes func() (<-chan api.FSEvent, func())) *Sampler {
	s := &Sampler{root: root, changes: changes}
	s.pub = pubsub.New(s.produce)
	return s
}

// Subscribe receives a sample every Interval (the first soon after) until cancel is
// called. A subscriber that hasn't read a sample gets the newer one instead.
func (s *Sampler) Subscribe() (<-chan api.SystemStats, func()) { return s.pub.Subscribe() }

func (s *Sampler) produce(ctx context.Context, publish func(api.SystemStats)) {
	if s.changes != nil {
		events, unsubscribe := s.changes()
		defer unsubscribe()
		go func() {
			for {
				select {
				case <-ctx.Done():
					return
				case <-events:
					s.mu.Lock()
					s.dirty = true
					s.mu.Unlock()
				}
			}
		}()
	}
	var prev *cpuTimes // this run's CPU baseline
	cpuPercent(&prev)
	select { // so the first sample has a real CPU figure
	case <-ctx.Done():
		return
	case <-time.After(firstWindow):
	}
	ticker := time.NewTicker(Interval)
	defer ticker.Stop()
	for {
		publish(s.sample(&prev))
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (s *Sampler) sample(prevCPU **cpuTimes) api.SystemStats {
	st := api.SystemStats{Time: time.Now().UnixMilli()}
	st.CPU.Percent = cpuPercent(prevCPU)
	st.CPU.Cores = runtime.NumCPU()
	if load1, err := readLoad1(); err == nil {
		st.CPU.Load1 = &load1
	}
	if total, available, err := readMemory(); err == nil {
		used := total - min(available, total)
		st.Memory = api.MemoryStats{Total: total, Used: used, Available: available}
		st.Memory.Percent = round1(float64(used) / float64(total) * 100)
	}
	st.Folder = s.folderStats()
	return st
}

// cpuPercent is the busy share of all cores since *prev, which it then moves to now.
func cpuPercent(prevp **cpuTimes) float64 {
	now, err := readCPUTimes()
	if err != nil {
		return 0
	}
	prev := *prevp
	*prevp = &now
	if prev == nil || now.total <= prev.total {
		return 0
	}
	busy := float64(now.busy - min(prev.busy, now.busy))
	return round1(clamp(busy/float64(now.total-prev.total)*100, 0, 100))
}

// folderStats returns the open folder's size. It is measured in the background: at once
// when another folder was opened, then as measureDue says (after files changed, every
// folderRefresh anyway, less often when measuring is slow or can't finish). Until the
// first measurement of a folder finishes it reports nil.
func (s *Sampler) folderStats() *api.FolderStats {
	root := s.root()
	if root == "" {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	current := s.folder != nil && s.folder.Path == root
	if !s.measuring && (!current || measureDue(*s.folder, s.folderTook, time.Since(s.folderAt), s.dirty)) {
		s.measuring, s.dirty = true, false
		go func() {
			start := time.Now()
			st := folderSize(root, folderBudget)
			s.mu.Lock()
			s.folder, s.folderAt, s.folderTook, s.measuring = &st, time.Now(), time.Since(start), false
			s.mu.Unlock()
		}()
	}
	if !current {
		return nil
	}
	f := *s.folder
	return &f
}

func round1(v float64) float64 { return float64(int64(v*10+0.5)) / 10 }

func clamp(v, lo, hi float64) float64 { return min(max(v, lo), hi) }
