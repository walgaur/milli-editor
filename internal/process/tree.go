package process

import (
	"os"
	"os/exec"
	"syscall"
)

// A tree is the process tree of one run: the program and every process it starts.
type tree interface {
	// prepare sets up cmd before it starts (its process group, its cgroup).
	prepare(cmd *exec.Cmd)
	// started is called once cmd has started. skip is a process whose memory and CPU
	// aren't the program's (the peak-measuring helper; 0 for none).
	started(cmd *exec.Cmd, skip int)
	// usage measures the tree's current resource use.
	usage() (Usage, error)
	// exceeded is closed when the tree goes over its memory limit and must be killed
	// (nil when the kernel enforces the limit itself).
	exceeded() <-chan struct{}
	// overLimit reports, after the run, whether it was killed for going over its limit.
	overLimit() bool
	// leaderExited is called once the run's first process has exited and been reaped.
	leaderExited()
	// kill ends every process in the tree. Safe to call repeatedly.
	kill()
	// close kills what's left and releases the tree's resources.
	close()
}

// newTree returns the tree for a run with the given memory limit (0 = none).
func (r *Runner) newTree(limit int64) (tree, error) {
	if r.cgroups != nil {
		return r.cgroups.newTree(limit)
	}
	return newPgroupTree(limit), nil
}

// sysProcAttr is how every run's top process starts: in a process group of its own (so
// the whole group can be signalled), and killed if Milli dies, so no program outlives it.
func sysProcAttr() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{Setpgid: true, Pdeathsig: syscall.SIGKILL}
}

// exitStatus is a process's exit code, or 128+n and the signal's name when a signal
// ended it (like a shell reports it).
func exitStatus(ps *os.ProcessState) (code int, signal string) {
	if ps == nil {
		return -1, ""
	}
	if ws, ok := ps.Sys().(syscall.WaitStatus); ok && ws.Signaled() {
		return 128 + int(ws.Signal()), ws.Signal().String()
	}
	return ps.ExitCode(), ""
}
