package process

import (
	"errors"
	"os/exec"
	"slices"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

// The process-group tree, used when cgroups can't be: the run is its own process group,
// and its memory is read from /proc. Only the run's own processes are read (walking down
// from its first process), at a pace that adapts to how close it is to the limit.
const (
	pollFastest = 10 * time.Millisecond  // just after the start, and near the limit
	pollShared  = 50 * time.Millisecond  // near the limit, when shared memory has to be told apart
	pollSlowest = 250 * time.Millisecond // far below the limit
	// Every so often all of /proc is scanned for the run's process group as well: a
	// process whose parent exited is no longer below the run's first process.
	groupScanEvery = 2 * time.Second
)

type pgroupTree struct {
	limit int64
	pid   int // the run's first process: the process group's id
	skip  int // a process not counted (the peak-measuring helper; 0 = none)

	// leaderGone is set once the first process has exited and been reaped: its id may
	// then belong to another program, so the tree is no longer walked from it.
	leaderGone atomic.Bool

	mu      sync.Mutex
	orphans []int // run processes found by the group scan that aren't below pid

	over     atomic.Bool
	overCh   chan struct{}
	stop     chan struct{}
	stopOnce sync.Once
}

func newPgroupTree(limit int64) *pgroupTree {
	return &pgroupTree{limit: limit, overCh: make(chan struct{}), stop: make(chan struct{})}
}

func (t *pgroupTree) prepare(cmd *exec.Cmd) { cmd.SysProcAttr = sysProcAttr() }

func (t *pgroupTree) started(cmd *exec.Cmd, skip int) {
	t.pid, t.skip = cmd.Process.Pid, skip
	if t.limit > 0 {
		go t.watch()
	}
}

// members are the run's processes now (without the skipped one).
func (t *pgroupTree) members() []int {
	var pids []int
	if !t.leaderGone.Load() {
		var ok bool
		if pids, ok = descendants(t.pid); !ok {
			pids = groupMembers(t.pid)
		}
	}
	t.mu.Lock()
	for _, p := range t.orphans {
		if !slices.Contains(pids, p) {
			pids = append(pids, p)
		}
	}
	t.mu.Unlock()
	return slices.DeleteFunc(pids, func(p int) bool { return p == t.skip })
}

// scanGroup refreshes the processes of the run's group that aren't below its first one.
func (t *pgroupTree) scanGroup() {
	all := groupMembers(t.pid)
	below, _ := descendants(t.pid)
	var orphans []int
	for _, p := range all {
		if !slices.Contains(below, p) {
			orphans = append(orphans, p)
		}
	}
	t.mu.Lock()
	t.orphans = orphans
	t.mu.Unlock()
}

// watch samples the run's memory until it goes over the limit or the run ends: quickly
// at first and near the limit, slowly while far below it.
func (t *pgroupTree) watch() {
	interval := pollFastest
	lastScan := time.Now()
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-t.stop:
			return
		case <-timer.C:
		}
		if time.Since(lastScan) >= groupScanEvery {
			t.scanGroup()
			lastScan = time.Now()
		}
		members := t.members()
		used := residentBytes(members)
		shared := used > t.limit
		if shared { // maybe only because what processes share (after a fork) counts for each
			used = sharedOutBytes(members)
		}
		if used > t.limit {
			t.over.Store(true)
			close(t.overCh)
			return
		}
		switch {
		case shared:
			interval = pollShared
		case used < t.limit/2:
			interval = min(interval*3/2, pollSlowest)
		default:
			interval = pollFastest
		}
		timer.Reset(interval)
	}
}

func (t *pgroupTree) usage() (Usage, error) {
	if t.pid == 0 {
		return Usage{}, errors.New("not started")
	}
	return usageOf(t.members()), nil
}

func (t *pgroupTree) exceeded() <-chan struct{} { return t.overCh }

func (t *pgroupTree) overLimit() bool { return t.over.Load() }

func (t *pgroupTree) leaderExited() { t.leaderGone.Store(true) }

// kill sends SIGKILL to the run's process group and to every process of the run found
// outside it (a child that started a session of its own). The measuring helper goes last:
// while it lives, the children of a killed process come to it, where they're found again.
func (t *pgroupTree) kill() {
	if t.pid == 0 {
		return
	}
	for range 50 {
		members := t.members()
		for _, p := range members {
			_ = syscall.Kill(p, syscall.SIGKILL)
		}
		if len(members) == 0 || t.skip == 0 || t.leaderGone.Load() {
			break
		}
		time.Sleep(time.Millisecond)
	}
	_ = syscall.Kill(-t.pid, syscall.SIGKILL)
}

func (t *pgroupTree) close() {
	t.stopOnce.Do(func() { close(t.stop) })
	t.kill()
}
