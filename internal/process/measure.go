package process

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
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

// probeArg makes Milli's binary exit at once: cgroup.go starts it so to check that
// programs can be started in a cgroup.
const probeArg = "__milli_probe__"

func init() {
	switch {
	case len(os.Args) > 4 && os.Args[1] == helperArg:
		stack, _ := strconv.ParseInt(os.Args[2], 10, 64)
		os.Exit(helperMain(stack, os.Args[3], os.Args[4:]))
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
func helperMain(stack int64, path string, args []string) int {
	out := os.NewFile(3, "report")
	if out == nil {
		return 127
	}
	syscall.CloseOnExec(3) // the program must not inherit it
	setStack(stack)
	cmd := &exec.Cmd{Path: path, Args: args, Stdin: os.Stdin, Stdout: os.Stdout, Stderr: os.Stderr,
		SysProcAttr: &syscall.SysProcAttr{Pdeathsig: syscall.SIGKILL}} // dies with the helper
	shrink()
	start := time.Now()
	if err := cmd.Start(); err != nil {
		fmt.Fprintf(out, "error %s\n", strings.ReplaceAll(err.Error(), "\n", " "))
		return 127
	}
	// The program counts the helper's memory at the moment it started (see helperArg);
	// the helper's peak right after is at least that.
	floor := ownPeak()
	_ = cmd.Wait()
	duration := time.Since(start)
	code, signal := exitStatus(cmd.ProcessState)
	var peak int64
	if ru, ok := cmd.ProcessState.SysUsage().(*syscall.Rusage); ok {
		peak = ru.Maxrss * 1024 // kilobytes on Linux
	}
	if signal == "" {
		signal = "-"
	}
	fmt.Fprintf(out, "done %d %s %d %d %d\n", code, strings.ReplaceAll(signal, " ", "_"), duration.Nanoseconds(), peak, floor)
	return 0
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

// helperCommand returns the command that runs args through the helper, and the pipe the
// helper reports on (the caller closes both ends). It returns a nil command if milli's
// own binary can't be found; the program then runs directly, without a peak.
func helperCommand(args []string, stack int64) (cmd *exec.Cmd, reportR, reportW *os.File, err error) {
	self, err := os.Executable()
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
	cmd = exec.Command(self, append([]string{helperArg, strconv.FormatInt(stack, 10), path}, args...)...)
	cmd.ExtraFiles = []*os.File{reportW}
	return cmd, reportR, reportW, nil
}

// shrink lowers the helper's own peak memory before it starts the program, which shares
// the helper's memory until it execs (and the kernel counts that towards the program's
// peak). Most of it is pages of milli's binary: read-only file pages, which the kernel
// reads back from the file when they're used again. Dropping them and resetting the
// helper's high-water mark ("5" to clear_refs) leaves only what the helper really uses.
// A mapping with changed (anonymous) pages is kept: those can't be read back.
func shrink() {
	smaps, err := os.ReadFile("/proc/self/smaps")
	if err != nil {
		return
	}
	var start, end uint64
	droppable := false
	for line := range strings.Lines(string(smaps)) {
		f := strings.Fields(line)
		if len(f) == 0 {
			continue
		}
		if lo, hi, ok := strings.Cut(f[0], "-"); ok && len(f) >= 5 {
			// A mapping: start-end perms offset dev inode [path].
			var err1, err2 error
			start, err1 = strconv.ParseUint(lo, 16, 64)
			end, err2 = strconv.ParseUint(hi, 16, 64)
			droppable = err1 == nil && err2 == nil && len(f) >= 6 && f[1][1] != 'w' && f[4] != "0" && strings.HasPrefix(f[5], "/")
			continue
		}
		if f[0] == "Anonymous:" && droppable {
			if len(f) >= 2 && f[1] == "0" {
				_, _, _ = syscall.Syscall(syscall.SYS_MADVISE, uintptr(start), uintptr(end-start), syscall.MADV_DONTNEED)
			}
			droppable = false
		}
	}
	_ = os.WriteFile("/proc/self/clear_refs", []byte("5"), 0)
}

// ownPeak returns the helper's own peak memory (VmHWM), or 0.
func ownPeak() int64 {
	status, err := os.ReadFile("/proc/self/status")
	if err != nil {
		return 0
	}
	for line := range strings.Lines(string(status)) {
		if rest, ok := strings.CutPrefix(line, "VmHWM:"); ok {
			f := strings.Fields(rest)
			if kb, err := strconv.ParseInt(f[0], 10, 64); err == nil && len(f) == 2 && f[1] == "kB" {
				return kb * 1024
			}
		}
	}
	return 0
}
