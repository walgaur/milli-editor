// Package process runs the user's programs (and compilers): each run is a process tree
// that can be measured, held to a memory limit, and killed as a whole, including any
// process the program starts.
//
// A tree is one of two kinds, chosen once when the Runner is made:
//
//   - cgroup (cgroup_linux.go): each run gets its own cgroup (Linux's control groups, v2). The
//     kernel enforces the memory limit exactly and kills every process in the run at once,
//     even ones that left the program's process group; nothing is polled. It needs a
//     cgroup Milli may manage, which systemd's user manager hands out (a scope of its own,
//     or the service's cgroup with Delegate=yes).
//   - process group (pgroup.go): the fallback. The run is a process group; its memory is
//     read from /proc, walking just the run's own processes at an adaptive pace.
//
// A program that should report its peak memory is started through a small helper
// (measure.go): the kernel's peak for a child of Milli would count Milli's own memory.
package process

import (
	"errors"
	"io"
	"log/slog"
	"time"
)

// Spec describes a process to run.
type Spec struct {
	Args []string // Args[0] is the program
	Dir  string   // working directory
	Env  []string // nil inherits Milli's environment
	// Stdin is copied to the program's stdin, which is closed when Stdin returns EOF
	// (nil = empty input). It may block (interactive input); the caller must make it
	// return once Run has returned, e.g. by closing the pipe it reads from.
	Stdin  io.Reader
	Stdout io.Writer
	Stderr io.Writer
	// MemoryLimitBytes limits the memory of the whole process tree; 0 means no limit.
	MemoryLimitBytes int64
	// Watch, if set, is called once the tree has started with a probe for its current
	// resource use. After Run returns the probe answers ErrFinished.
	Watch func(probe func() (Usage, error))
	// MeasurePeak reports the program's peak memory in Result.PeakMemoryBytes.
	MeasurePeak bool
	// StackBytes raises the program's stack limit (deep recursion), within the system's
	// hard limit; 0 leaves it as inherited. Only with MeasurePeak (the helper sets it).
	StackBytes int64
}

// Stat is what Milli knows of a process (on Linux, from /proc/<pid>/stat; ReadStat).
type Stat struct {
	PPID     int   // field 4
	Pgrp     int   // field 5
	Session  int   // field 6
	CPUTicks int64 // utime + stime (fields 14, 15), in clockTicks
	RSSPages int64 // field 24
}

type Usage struct {
	MemoryBytes int64         // memory the processes hold now
	CPUTime     time.Duration // user + system CPU time used so far
}

// ErrFinished is returned by a usage probe once its process tree has finished.
var ErrFinished = errors.New("process finished")

// Result describes how a process ended.
type Result struct {
	ExitCode       int
	Signal         string // set when the process was ended by a signal ("killed")
	Killed         bool   // killed because the context was cancelled
	MemoryExceeded bool   // killed because the memory limit was exceeded
	Duration       time.Duration
	// PeakMemoryBytes is the most memory the program held at once (its largest process,
	// like a judge measures it). 0 if not measured: MeasurePeak unset, or the program
	// didn't end by itself.
	PeakMemoryBytes int64
	// PeakMemoryAtMost means the program used PeakMemoryBytes or less: it used less than
	// the few MB that measuring it can see.
	PeakMemoryAtMost bool
}

// Options configure NewRunner.
type Options struct {
	// Cgroups asks for a cgroup per run (see the package doc). Setting them up moves Milli
	// into a cgroup of its own, so only the server asks; when they can't be used the runner
	// falls back to process groups.
	Cgroups bool
	// Log, if set, says which kind of process tree is used and, for the fallback, why.
	Log *slog.Logger
}

// Runner runs process trees. It is safe for concurrent use.
type Runner struct {
	cgroups *cgroupRoot // nil: process groups
}

// NewRunner returns a Runner, setting up cgroups first if asked to.
func NewRunner(opts Options) *Runner {
	r := &Runner{}
	if !opts.Cgroups {
		return r
	}
	root, err := setupCgroups()
	switch {
	case err != nil && opts.Log != nil:
		opts.Log.Info("memory limits: watching each program's processes (cgroups can't be used: " + err.Error() + ")")
	case err == nil:
		r.cgroups = root
		if opts.Log != nil {
			opts.Log.Info("memory limits: a cgroup for each run", "cgroup", root.dir)
		}
	}
	return r
}

// UsesCgroups reports whether runs get a cgroup each.
func (r *Runner) UsesCgroups() bool { return r.cgroups != nil }
