// Package toolchain detects installed compilers/interpreters and plans their installation.
package toolchain

import (
	"context"
	"os/exec"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"

	"milli/internal/language"
)

const versionTimeout = 5 * time.Second

// Status is the detection result for one language.
type Status struct {
	Available bool
	Command   []string // the candidate that worked, e.g. ["py", "-3"]
	Version   string   // first line of the version output
}

// Detector finds toolchains and caches results for a short time, so newly installed
// toolchains show up without restarting milli.
type Detector struct {
	ttl  time.Duration
	goos string
	now  func() time.Time

	mu    sync.Mutex
	cache map[string]cachedStatus
}

type cachedStatus struct {
	status Status
	at     time.Time
}

// NewDetector returns a Detector whose results are reused for ttl.
func NewDetector(ttl time.Duration) *Detector {
	return &Detector{ttl: ttl, goos: runtime.GOOS, now: time.Now, cache: map[string]cachedStatus{}}
}

// Detect returns the toolchain status for a language.
func (d *Detector) Detect(ctx context.Context, def language.Definition) Status {
	d.mu.Lock()
	c, ok := d.cache[def.ID]
	d.mu.Unlock()
	if ok && d.now().Sub(c.at) < d.ttl {
		return c.status
	}
	st := d.detect(ctx, def)
	if ctx.Err() == nil { // don't cache a result cut short by cancellation
		d.mu.Lock()
		d.cache[def.ID] = cachedStatus{status: st, at: d.now()}
		d.mu.Unlock()
	}
	return st
}

// DetectAll detects every language concurrently, returning statuses keyed by language id.
func (d *Detector) DetectAll(ctx context.Context, defs []language.Definition) map[string]Status {
	out := make(map[string]Status, len(defs))
	var mu sync.Mutex
	var wg sync.WaitGroup
	for _, def := range defs {
		wg.Go(func() {
			st := d.Detect(ctx, def)
			mu.Lock()
			out[def.ID] = st
			mu.Unlock()
		})
	}
	wg.Wait()
	return out
}

func (d *Detector) detect(ctx context.Context, def language.Definition) Status {
	for _, c := range def.Detect {
		if len(c.Command) == 0 || (len(c.OS) > 0 && !slices.Contains(c.OS, d.goos)) {
			continue
		}
		if _, err := exec.LookPath(c.Command[0]); err != nil {
			continue
		}
		version, ok := runVersion(ctx, append(slices.Clone(c.Command), c.VersionArgs...))
		if !ok {
			continue
		}
		return Status{Available: true, Command: slices.Clone(c.Command), Version: version}
	}
	return Status{}
}

func runVersion(ctx context.Context, args []string) (string, bool) {
	ctx, cancel := context.WithTimeout(ctx, versionTimeout)
	defer cancel()
	out, err := exec.CommandContext(ctx, args[0], args[1:]...).CombinedOutput()
	if err != nil {
		return "", false
	}
	for line := range strings.SplitSeq(string(out), "\n") {
		if line = strings.TrimSpace(line); line != "" {
			return line, true
		}
	}
	return "", true
}
