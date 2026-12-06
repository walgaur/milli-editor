package runner

import (
	"context"
	"math"
	"sync"
	"time"

	"milli/internal/api"
	"milli/internal/pubsub"
)

// FeedInterval is how often the run list is sent while something runs (for the usage
// numbers); a run starting or ending sends it at once.
const FeedInterval = 2 * time.Second

// Feed reports every run in progress, from every browser tab, with the CPU and memory its
// compiler or program uses. The page shows it, and the tray lists the runs.
type Feed struct {
	r   *Runner
	pub *pubsub.Latest[api.RunList]

	mu      sync.Mutex
	prevCPU map[*ActiveProcess]cpuSample // the live list's CPU baselines
}

type cpuSample struct {
	cpu time.Duration
	at  time.Time
}

func newFeed(r *Runner) *Feed {
	f := &Feed{r: r, prevCPU: map[*ActiveProcess]cpuSample{}}
	f.pub = pubsub.New(f.produce)
	return f
}

// Subscribe receives the run list now, whenever a run starts or ends, and every
// FeedInterval while any run is going.
func (f *Feed) Subscribe() (<-chan api.RunList, func()) { return f.pub.Subscribe() }

// Snapshot lists the runs now: the latest list sent to subscribers if there are any,
// otherwise one measured now (CPU use since each process started). It never disturbs the
// subscribers' CPU measurements.
func (f *Feed) Snapshot() api.RunList {
	if l, ok := f.pub.Last(); ok {
		return l
	}
	return f.list(nil)
}

func (f *Feed) produce(ctx context.Context, publish func(api.RunList)) {
	f.mu.Lock()
	f.prevCPU = map[*ActiveProcess]cpuSample{}
	f.mu.Unlock()
	changes := f.r.runs.changes()
	ticker := time.NewTicker(FeedInterval)
	defer ticker.Stop()
	last := f.list(f.prevCPU)
	publish(last)
	for {
		select {
		case <-ctx.Done():
			return
		case <-changes:
		case <-ticker.C:
			if len(last.Runs) == 0 {
				continue // nothing running: nothing to refresh
			}
		}
		last = f.list(f.prevCPU)
		publish(last)
	}
}

// list builds the run list, measuring each run's processes. CPU % is over the time since
// the previous measurement in baselines (updated), or since the process started when
// baselines is nil.
func (f *Feed) list(baselines map[*ActiveProcess]cpuSample) api.RunList {
	now := time.Now()
	out := api.RunList{Now: now.UnixMilli(), Runs: []api.RunInfo{}}
	seen := map[*ActiveProcess]cpuSample{}
	for _, rn := range f.r.runs.snapshot() {
		r := rn.info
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
		for _, a := range rn.procs {
			info.Phase = a.Phase
			info.MemoryLimitBytes = max(info.MemoryLimitBytes, a.MemoryLimitBytes)
			u, err := a.Usage()
			if err != nil { // finished meanwhile
				continue
			}
			info.MemoryBytes += u.MemoryBytes
			prev := cpuSample{at: a.Started}
			if baselines != nil {
				f.mu.Lock()
				if p, ok := baselines[a]; ok {
					prev = p
				}
				f.mu.Unlock()
			}
			if wall := now.Sub(prev.at); wall > 0 {
				info.CPUPercent += round1(max(0, float64(u.CPUTime-prev.cpu)/float64(wall)*100))
			}
			seen[a] = cpuSample{cpu: u.CPUTime, at: now}
		}
		out.Runs = append(out.Runs, info)
	}
	if baselines != nil {
		f.mu.Lock()
		f.prevCPU = seen // forgets finished processes
		f.mu.Unlock()
	}
	return out
}

func round1(v float64) float64 { return math.Round(v*10) / 10 }
