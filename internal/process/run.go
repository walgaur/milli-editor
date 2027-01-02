package process

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"sync"
	"time"
)

// drainTimeout bounds how long Run waits for the output pipes to close after the tree was
// killed (a process that escaped the tree could otherwise hold them open forever).
const drainTimeout = 2 * time.Second

// Run starts spec as a process tree and waits for it to end. Cancelling ctx kills the
// whole tree. An error is returned only when the process couldn't be started.
func (r *Runner) Run(ctx context.Context, spec Spec) (Result, error) {
	if len(spec.Args) == 0 {
		return Result{}, errors.New("process: empty command")
	}
	var cmd *exec.Cmd
	var reportR, reportW *os.File
	if spec.MeasurePeak {
		var err error
		if cmd, reportR, reportW, err = helperCommand(spec.Args, spec.StackBytes, r.cgroups == nil); err != nil {
			return Result{}, fmt.Errorf("start %s: %w", spec.Args[0], err)
		}
	}
	measured := cmd != nil
	if !measured {
		cmd = exec.Command(spec.Args[0], spec.Args[1:]...)
	}
	cmd.Dir = spec.Dir
	cmd.Env = spec.Env

	t, err := r.newTree(spec.MemoryLimitBytes)
	if err != nil {
		closeFiles(reportR, reportW)
		return Result{}, fmt.Errorf("start %s: %w", spec.Args[0], err)
	}
	defer t.close()
	t.prepare(cmd)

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
	t.started(cmd, skip)

	drained := p.pump(spec)
	if spec.Watch != nil {
		// The probe is serialized with the end of Run: once Run returns it only says
		// that the program finished.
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
			return t.usage()
		})
	}

	waitDone := make(chan error, 1)
	go func() { waitDone <- cmd.Wait() }()

	var res Result
	select {
	case <-waitDone:
	case <-ctx.Done():
		res.Killed = true
		t.kill()
		<-waitDone
	case <-t.exceeded():
		t.kill()
		<-waitDone
	}
	res.Duration = time.Since(start)
	t.leaderExited()

	// The main process is gone; kill anything it left behind so the pipes close.
	t.kill()
	res.MemoryExceeded = t.overLimit()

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
