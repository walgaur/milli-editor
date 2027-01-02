package process

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// The kernel's peak memory for a child (ru_maxrss from wait4) is wrong for a program
// started by milli itself: the child shares milli's memory until it execs, and that memory
// counts towards the child's peak. So a program that measures its peak memory is started
// through a helper: milli's own binary, re-run with helperArg. The helper is small, so
// the program's peak is right down to about the helper's own (around 3 MB; see shrink).
// The helper runs the program, waits, and writes its exit status, run time and peak
// memory to fd 3.
//
// The helper is dispatched from this package's init, before main runs (it works in test
// binaries too). Packages initialized earlier only cost the helper their init work.
const helperArg = "__milli_measure__"

// adoptArg (after the stack size; "-" for no) has the helper keep hold of the program's
// processes whose parent ended: see helperMain.
const adoptArg = "adopt"

// probeArg makes Milli's binary exit at once: cgroup_linux.go starts it so to check
// that programs can be started in a cgroup.
const probeArg = "__milli_probe__"

func init() {
	switch {
	case len(os.Args) > 5 && os.Args[1] == helperArg:
		stack, _ := strconv.ParseInt(os.Args[2], 10, 64)
		os.Exit(helperMain(stack, os.Args[3] == adoptArg, os.Args[4], os.Args[5:]))
	case len(os.Args) == 2 && os.Args[1] == probeArg:
		os.Exit(0)
	}
}

// report is what the helper tells milli about the program it ran.
type report struct {
	exitCode  int
	signal    string
	duration  time.Duration
	peakBytes int64
	// floorBytes is the helper's own memory counted in peakBytes: a peak no higher means
	// the program used at most that.
	floorBytes int64
	startErr   string
}

// helperMain runs path with args (args[0] is the program's argv[0]) and writes a report
// to fd 3. A stack size above 0 becomes the program's stack limit.
//
// With adopt (no cgroup holds the run's processes together), a process whose parent ended
// becomes the helper's child rather than init's. So it's still below the run's first process,
// where it's counted and can be stopped, and the helper ends the ones left at the end.
func helperMain(stack int64, adopt bool, path string, args []string) int {
	out := os.NewFile(3, "report")
	if out == nil {
		return 127
	}
	syscall.CloseOnExec(3) // the program must not inherit it
	setStack(stack)
	noCoreDump()
	if adopt {
		adoptOrphans()
	}
	// A program may signal its whole process group, which this helper is in: it must live on
	// to report. (A signal that's caught is back at its default in the program.)
	signal.Notify(make(chan os.Signal, 1))
	cmd := &exec.Cmd{Path: path, Args: args, Stdin: os.Stdin, Stdout: os.Stdout, Stderr: os.Stderr,
		SysProcAttr: helperAttr()} // dies with the helper, where the system allows
	shrink()
	start := time.Now()
	if err := cmd.Start(); err != nil {
		fmt.Fprintf(out, "error %s\n", strings.ReplaceAll(err.Error(), "\n", " "))
		return 127
	}
	// The program counts the helper's memory at the moment it started (see helperArg);
	// the helper's peak right after is at least that.
	floor := ownPeak()
	ws, ru := waitFor(cmd.Process.Pid)
	duration := time.Since(start)
	code, killedBy := waitStatus(ws)
	peak := ru.Maxrss * maxrssUnit
	if killedBy == "" {
		killedBy = "-"
	}
	fmt.Fprintf(out, "done %d %s %d %d %d\n", code, strings.ReplaceAll(killedBy, " ", "_"), duration.Nanoseconds(), peak, floor)
	if adopt {
		endOrphans()
	}
	return 0
}

// waitFor waits for the program to end. Adopted processes that end before it are cleared
// away meanwhile.
func waitFor(pid int) (ws syscall.WaitStatus, ru syscall.Rusage) {
	for {
		got, err := syscall.Wait4(-1, &ws, 0, &ru)
		if got == pid || (err != nil && !errors.Is(err, syscall.EINTR)) {
			return ws, ru
		}
	}
}

// parseReport reads the helper's report; ok is false if it has none (it was killed).
func parseReport(r io.Reader) (report, bool) {
	line, err := bufio.NewReader(io.LimitReader(r, 4096)).ReadString('\n')
	if err != nil {
		return report{}, false
	}
	line = strings.TrimSuffix(line, "\n")
	if msg, ok := strings.CutPrefix(line, "error "); ok {
		return report{startErr: msg}, true
	}
	f := strings.Fields(line)
	if len(f) != 6 || f[0] != "done" {
		return report{}, false
	}
	code, err1 := strconv.Atoi(f[1])
	ns, err2 := strconv.ParseInt(f[3], 10, 64)
	peak, err3 := strconv.ParseInt(f[4], 10, 64)
	floor, err4 := strconv.ParseInt(f[5], 10, 64)
	if err := errors.Join(err1, err2, err3, err4); err != nil {
		return report{}, false
	}
	rep := report{exitCode: code, duration: time.Duration(ns), peakBytes: peak, floorBytes: floor}
	if f[2] != "-" {
		rep.signal = strings.ReplaceAll(f[2], "_", " ")
	}
	return rep, true
}

// setStack sets the stack limit the program inherits: deep recursion (a DFS on 10^6
// nodes) crashes at the usual 8 MB where judges allow far more. Never above the hard
// limit, and never "unlimited", which gives the program another memory layout.
func setStack(bytes int64) {
	const unlimited = ^uint64(0) // RLIM_INFINITY
	var lim syscall.Rlimit
	if bytes <= 0 || syscall.Getrlimit(syscall.RLIMIT_STACK, &lim) != nil {
		return
	}
	want := uint64(bytes)
	if lim.Max != unlimited && want > lim.Max {
		want = lim.Max
	}
	if want > lim.Cur {
		lim.Cur = want
		_ = syscall.Setrlimit(syscall.RLIMIT_STACK, &lim)
	}
}

// noCoreDump keeps a program that crashes from writing a core dump, which takes several times
// as long as the crash and counts as its run time. The limit is 1 byte, not 0: where dumps go
// to a program (systemd-coredump), Linux still starts that at 0 but not at 1, and 1 is too
// small for a dump file too.
func noCoreDump() {
	var lim syscall.Rlimit
	if syscall.Getrlimit(syscall.RLIMIT_CORE, &lim) != nil {
		return
	}
	lim.Cur = min(1, lim.Max)
	_ = syscall.Setrlimit(syscall.RLIMIT_CORE, &lim)
}

// helperCommand returns the command that runs args through the helper, and the pipe the
// helper reports on (the caller closes both ends). It returns a nil command if milli's
// own binary can't be found; the program then runs directly, without a peak.
func helperCommand(args []string, stack int64, adopt bool) (cmd *exec.Cmd, reportR, reportW *os.File, err error) {
	self, err := OwnProgram()
	if err != nil {
		return nil, nil, nil, nil
	}
	path, err := exec.LookPath(args[0])
	if err != nil {
		return nil, nil, nil, err
	}
	reportR, reportW, err = os.Pipe()
	if err != nil {
		return nil, nil, nil, fmt.Errorf("create report pipe: %w", err)
	}
	orphans := "-"
	if adopt {
		orphans = adoptArg
	}
	cmd = exec.Command(self, append([]string{helperArg, strconv.FormatInt(stack, 10), orphans, path}, args...)...)
	cmd.Args[0] = "milli" // what ps shows
	cmd.ExtraFiles = []*os.File{reportW}
	return cmd, reportR, reportW, nil
}
