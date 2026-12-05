// Package process starts program trees that can be killed as a whole and limits their
// memory. Milli editor runs on Linux: process groups, /proc for memory and CPU time.
package process

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"sync"
	"time"
)

// drainTimeout bounds how long we wait for output pipes to close after the process tree
// was killed (a process that escaped the tree could otherwise hold them open forever).
const drainTimeout = 2 * time.Second

// Spec describes a process to run.
type Spec struct {
	Args []string // Args[0] is the program
	Dir  string   // working directory
	Env  []string // nil inherits milli's environment
	// Stdin is copied to the program's stdin, which is closed when Stdin returns EOF
	// (nil = empty input). It may block (interactive input); the caller must make it
	// return once Run has returned, e.g. by closing the pipe it reads from.
	Stdin  io.Reader
	Stdout io.Writer
	Stderr io.Writer
	// MemoryLimitBytes limits the total memory of the process tree; 0 disables the limit.
	MemoryLimitBytes int64
	// Watch, if set, is called once the tree has started with a probe for its current
	// resource use. The probe must not be called after Run returns.
	Watch func(probe func() (Usage, error))
	// MeasurePeak reports the program's peak memory in Result.PeakMemoryBytes.
	MeasurePeak bool
}

// Usage is a running process tree's resource use.
type Usage struct {
	MemoryBytes int64         // resident memory of the processes alive now
	CPUTime     time.Duration // user + system CPU time used so far by those processes
}

// ErrFinished is returned by a usage probe once its process tree has finished.
var ErrFinished = errors.New("process finished")

// Result describes how a process ended.
type Result struct {
	ExitCode       int
	Signal         string // set when the process was terminated by a signal (Unix)
	Killed         bool   // killed because the context was cancelled
	MemoryExceeded bool   // killed (or failed) because the memory limit was exceeded
	Duration       time.Duration
	// PeakMemoryBytes is the most memory the program held at once (its largest process,
	// like a judge measures it). 0 if not measured: MeasurePeak unset, or the program
	// didn't end by itself.
	PeakMemoryBytes int64
	// PeakMemoryAtMost means the program used PeakMemoryBytes or less: it used less than
	// the few MB that measuring it can see.
	PeakMemoryAtMost bool
}

// ProcessRunner runs a process tree to completion.
type ProcessRunner interface {
	// Run starts spec and waits for it. Cancelling ctx kills the entire process tree.
	// An error is returned only when the process could not be started.
	Run(ctx context.Context, spec Spec) (Result, error)
}

// ProcessGroup is a started process tree that can be killed as a whole.
type ProcessGroup interface {
	// Kill terminates every process in the tree. Safe to call repeatedly.
	Kill()
	// Limiter returns the memory limiter attached to the group (never nil).
	Limiter() MemoryLimiter
	// Close releases OS resources (and kills anything left in the tree).
	Close()
	// Usage measures the tree's current resource use.
	Usage() (Usage, error)
}

// MemoryLimiter watches a process tree's memory use.
type MemoryLimiter interface {
	// Exceeded is closed once the tree exceeded the limit.
	Exceeded() <-chan struct{}
}

// NewRunner returns the ProcessRunner for the current OS.
func NewRunner() ProcessRunner { return osRunner{} }

type osRunner struct{}

func (osRunner) Run(ctx context.Context, spec Spec) (Result, error) {
	if len(spec.Args) == 0 {
		return Result{}, errors.New("process: empty command")
	}
	var cmd *exec.Cmd
	var reportR, reportW *os.File
	if spec.MeasurePeak {
		var err error
		if cmd, reportR, reportW, err = helperCommand(spec.Args); err != nil {
			return Result{}, fmt.Errorf("start %s: %w", spec.Args[0], err)
		}
	}
	measured := cmd != nil
	if !measured {
		cmd = exec.Command(spec.Args[0], spec.Args[1:]...)
	}
	cmd.Dir = spec.Dir
	cmd.Env = spec.Env
	configureCmd(cmd)

	p, err := newPipes()
	if err != nil {
		closeFiles(reportR, reportW)
		return Result{}, err
	}
	cmd.Stdin, cmd.Stdout, cmd.Stderr = p.stdinR, p.stdoutW, p.stderrW

	start := time.Now()
	if err := cmd.Start(); err != nil {
		p.closeAll()
		closeFiles(reportR, reportW)
		return Result{}, fmt.Errorf("start %s: %w", spec.Args[0], err)
	}
	p.closeChildEnds()
	closeFiles(reportW)
	defer closeFiles(reportR)

	skip := 0
	if measured {
		skip = cmd.Process.Pid // the helper's own memory and CPU aren't the program's
	}
	group, err := attachGroup(cmd, spec.MemoryLimitBytes, skip)
	if err != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		p.closeAll()
		return Result{}, fmt.Errorf("attach process group: %w", err)
	}
	defer group.Close()

	drained := p.pump(spec)
	if spec.Watch != nil {
		// The probe is serialized with the end of Run: after Run returns (and before the
		// group is closed) it only reports that the program finished.
		var mu sync.Mutex
		finished := false
		defer func() {
			mu.Lock()
			finished = true
			mu.Unlock()
		}()
		spec.Watch(func() (Usage, error) {
			mu.Lock()
			defer mu.Unlock()
			if finished {
				return Usage{}, ErrFinished
			}
			return group.Usage()
		})
	}

	waitDone := make(chan error, 1)
	go func() { waitDone <- cmd.Wait() }()

	var res Result
	select {
	case <-waitDone:
	case <-ctx.Done():
		res.Killed = true
		group.Kill()
		<-waitDone
	case <-group.Limiter().Exceeded():
		res.MemoryExceeded = true
		group.Kill()
		<-waitDone
	}
	res.Duration = time.Since(start)

	// The main process is gone; kill anything it left behind so pipes close.
	group.Kill()
	select {
	case <-group.Limiter().Exceeded():
		res.MemoryExceeded = true // exceeded while the tree was being killed
	default:
	}

	select {
	case <-drained:
	case <-time.After(drainTimeout):
		p.closeParentEnds()
		<-drained
	}
	p.closeParentEnds()

	res.ExitCode, res.Signal = exitStatus(cmd.ProcessState)
	if measured && !res.Killed && !res.MemoryExceeded {
		// The helper is gone, so its report (if any) is complete.
		if rep, ok := parseReport(reportR); ok {
			if rep.startErr != "" {
				return Result{}, fmt.Errorf("start %s: %s", spec.Args[0], rep.startErr)
			}
			res.ExitCode, res.Signal = rep.exitCode, rep.signal
			res.Duration = rep.duration // without the helper's own start-up
			res.PeakMemoryBytes = rep.peakBytes
			res.PeakMemoryAtMost = rep.peakBytes <= rep.floorBytes
		}
	}
	return res, nil
}

// pipes are created explicitly (instead of letting os/exec copy) so that Wait returns
// as soon as the main process exits, even if a child still holds the pipes open.
type pipes struct {
	stdinR, stdinW   *os.File
	stdoutR, stdoutW *os.File
	stderrR, stderrW *os.File
}

func newPipes() (*pipes, error) {
	var p pipes
	var err error
	if p.stdinR, p.stdinW, err = os.Pipe(); err != nil {
		return nil, fmt.Errorf("create stdin pipe: %w", err)
	}
	if p.stdoutR, p.stdoutW, err = os.Pipe(); err != nil {
		p.closeAll()
		return nil, fmt.Errorf("create stdout pipe: %w", err)
	}
	if p.stderrR, p.stderrW, err = os.Pipe(); err != nil {
		p.closeAll()
		return nil, fmt.Errorf("create stderr pipe: %w", err)
	}
	return &p, nil
}

// pump feeds stdin and copies stdout/stderr; the returned channel closes when both
// output streams reached EOF (or were closed).
func (p *pipes) pump(spec Spec) <-chan struct{} {
	go func() {
		if spec.Stdin != nil {
			_, _ = io.Copy(p.stdinW, spec.Stdin) // EPIPE if the program exits without reading
		}
		_ = p.stdinW.Close()
	}()
	var wg sync.WaitGroup
	copyStream := func(dst io.Writer, src *os.File) {
		defer wg.Done()
		if dst == nil {
			dst = io.Discard
		}
		_, _ = io.Copy(dst, src)
	}
	wg.Add(2)
	go copyStream(spec.Stdout, p.stdoutR)
	go copyStream(spec.Stderr, p.stderrR)
	done := make(chan struct{})
	go func() {
		wg.Wait()
		close(done)
	}()
	return done
}

func (p *pipes) closeChildEnds() {
	closeFiles(p.stdinR, p.stdoutW, p.stderrW)
}

func (p *pipes) closeParentEnds() {
	closeFiles(p.stdinW, p.stdoutR, p.stderrR)
}

func (p *pipes) closeAll() {
	p.closeChildEnds()
	p.closeParentEnds()
}

func closeFiles(files ...*os.File) {
	for _, f := range files {
		if f != nil {
			_ = f.Close()
		}
	}
}

// noLimit is a MemoryLimiter that never triggers.
type noLimit struct{}

var neverClosed = make(chan struct{})

func (noLimit) Exceeded() <-chan struct{} { return neverClosed }
