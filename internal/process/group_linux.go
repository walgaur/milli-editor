package process

import (
	"errors"
	"os"
	"os/exec"
	"sync"
	"syscall"
	"time"
)

// configureCmd puts the child in a new process group so the whole tree can be killed.
func configureCmd(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
}

type unixGroup struct {
	pgid    int
	skip    int // a process of the group not counted in its usage (0: none)
	limiter MemoryLimiter
	stop    func()
}

func attachGroup(cmd *exec.Cmd, memLimit int64, skip int) (ProcessGroup, error) {
	g := &unixGroup{pgid: cmd.Process.Pid, skip: skip, limiter: noLimit{}, stop: func() {}}
	if memLimit > 0 {
		l := newPollingLimiter(g.pgid, skip, memLimit)
		g.limiter, g.stop = l, l.stopPolling
	}
	return g, nil
}

func (g *unixGroup) Kill() {
	if err := syscall.Kill(-g.pgid, syscall.SIGKILL); err != nil && !errors.Is(err, syscall.ESRCH) {
		// Fall back to the leader alone; nothing else we can do.
		_ = syscall.Kill(g.pgid, syscall.SIGKILL)
	}
}

func (g *unixGroup) Limiter() MemoryLimiter { return g.limiter }

func (g *unixGroup) Usage() (Usage, error) { return groupUsage(g.pgid, g.skip) }

func (g *unixGroup) Close() {
	g.stop()
	g.Kill()
}

func exitStatus(ps *os.ProcessState) (code int, signal string) {
	if ps == nil {
		return -1, ""
	}
	if ws, ok := ps.Sys().(syscall.WaitStatus); ok && ws.Signaled() {
		return 128 + int(ws.Signal()), ws.Signal().String()
	}
	return ps.ExitCode(), ""
}

// pollingLimiter samples the total RSS of a process group and signals when it exceeds the
// limit (rlimits are unreliable for this: they limit address space per process, not the
// resident memory of the whole tree).
type pollingLimiter struct {
	exceeded chan struct{}
	done     chan struct{}
	stopOnce sync.Once
}

func newPollingLimiter(pgid, skip int, limit int64) *pollingLimiter {
	l := &pollingLimiter{exceeded: make(chan struct{}), done: make(chan struct{})}
	go l.poll(pgid, skip, limit)
	return l
}

func (l *pollingLimiter) poll(pgid, skip int, limit int64) {
	ticker := time.NewTicker(memoryPollInterval)
	defer ticker.Stop()
	for {
		u, err := groupUsage(pgid, skip)
		if err == nil && u.MemoryBytes > limit {
			close(l.exceeded)
			return
		}
		select {
		case <-l.done:
			return
		case <-ticker.C:
		}
	}
}

func (l *pollingLimiter) Exceeded() <-chan struct{} { return l.exceeded }

func (l *pollingLimiter) stopPolling() { l.stopOnce.Do(func() { close(l.done) }) }
