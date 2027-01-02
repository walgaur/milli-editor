package process

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"milli/internal/testenv"
)

// runners are the two kinds of process tree. The cgroup one is skipped where cgroups
// can't be used (no systemd user session, cgroup v1, an old kernel).
func runners(t *testing.T) map[string]*Runner {
	t.Helper()
	out := map[string]*Runner{"process group": NewRunner(Options{})}
	if r := cgroupRunner(); r != nil {
		out["cgroup"] = r
	}
	return out
}

// cgroupSetup is the cgroup runner, or why there's none (shown when a test needs it).
var cgroupSetup = sync.OnceValues(func() (*Runner, error) {
	root, err := setupCgroups()
	if err != nil {
		return nil, err
	}
	return &Runner{cgroups: root}, nil
})

func cgroupRunner() *Runner {
	r, _ := cgroupSetup()
	return r
}

// noCgroups says why there's no cgroup runner.
func noCgroups() string {
	_, err := cgroupSetup()
	return fmt.Sprintf("cgroups aren't available here (Milli must run inside a user's systemd): %v", err)
}

func needPython(t *testing.T) string {
	t.Helper()
	py, err := exec.LookPath("python3")
	if err != nil {
		testenv.Need(t, "python3", "python3 not installed")
	}
	return py
}

// A program going over its memory limit is stopped, and the result says so.
func TestMemoryLimit(t *testing.T) {
	py := needPython(t)
	script := "import time\nx = bytearray(300 << 20)\nfor i in range(0, len(x), 4096): x[i] = 1\ntime.sleep(10)\n"
	for name, r := range runners(t) {
		t.Run(name, func(t *testing.T) {
			start := time.Now()
			res, err := r.Run(context.Background(), Spec{Args: []string{py, "-c", script}, MemoryLimitBytes: 64 << 20})
			if err != nil {
				t.Fatal(err)
			}
			if !res.MemoryExceeded || res.Killed || time.Since(start) > 5*time.Second {
				t.Fatalf("result %+v after %v", res, time.Since(start))
			}
		})
	}
	// A program within its limit is left alone.
	for name, r := range runners(t) {
		t.Run(name+", within", func(t *testing.T) {
			res, err := r.Run(context.Background(), Spec{Args: []string{py, "-c", "x = bytearray(8 << 20)"}, MemoryLimitBytes: 64 << 20})
			if err != nil || res.MemoryExceeded || res.ExitCode != 0 {
				t.Fatalf("result %+v, %v", res, err)
			}
		})
	}
}

// Stopping a run also ends a child that started a session of its own (and so left the
// run's process group).
func TestStopKillsChildInItsOwnSession(t *testing.T) {
	if _, err := exec.LookPath("setsid"); err != nil {
		testenv.Need(t, "setsid", "setsid not installed")
	}
	for name, r := range runners(t) {
		t.Run(name, func(t *testing.T) {
			pidFile := filepath.Join(t.TempDir(), "pid")
			ctx, cancel := context.WithCancel(context.Background())
			go func() {
				for range 100 {
					if data, _ := os.ReadFile(pidFile); len(data) > 0 {
						break
					}
					time.Sleep(20 * time.Millisecond)
				}
				cancel()
			}()
			res, err := r.Run(ctx, Spec{Args: []string{"sh", "-c", "setsid sleep 300 & echo $! > " + pidFile + "; sleep 300"}})
			if err != nil || !res.Killed {
				t.Fatalf("result %+v, %v", res, err)
			}
			data, _ := os.ReadFile(pidFile)
			pid, err := strconv.Atoi(strings.TrimSpace(string(data)))
			if err != nil {
				t.Fatalf("pid file: %q", data)
			}
			for range 50 { // its new parent (init) reaps it
				if syscall.Kill(pid, 0) != nil {
					return
				}
				time.Sleep(20 * time.Millisecond)
			}
			t.Fatalf("the child in its own session (pid %d) survived", pid)
		})
	}
}

// A process that left the run for good (a session of its own, and its parent gone) ends with
// the run, whether the program ends by itself or is stopped, and doesn't hold it up.
func TestDetachedChildEndsWithTheRun(t *testing.T) {
	if _, err := exec.LookPath("setsid"); err != nil {
		testenv.Need(t, "setsid", "setsid not installed")
	}
	for name, r := range runners(t) {
		for _, stopped := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s, stopped %v", name, stopped), func(t *testing.T) {
				pidFile := filepath.Join(t.TempDir(), "pid")
				program := "setsid sh -c 'sleep 300 & echo $! > " + pidFile + ".new; mv " + pidFile + ".new " + pidFile + "'; while [ ! -e " + pidFile + " ]; do sleep 0.01; done"
				ctx, cancel := context.WithCancel(context.Background())
				defer cancel()
				if stopped {
					program += "; sleep 300"
					go func() {
						for range 500 {
							if _, err := os.Stat(pidFile); err == nil {
								break
							}
							time.Sleep(10 * time.Millisecond)
						}
						cancel()
					}()
				}
				start := time.Now()
				res, err := r.Run(ctx, Spec{Args: []string{"sh", "-c", program}, MeasurePeak: true, MemoryLimitBytes: 64 << 20})
				if err != nil || res.Killed != stopped || (!stopped && res.ExitCode != 0) {
					t.Fatalf("result %+v, %v", res, err)
				}
				if took := time.Since(start); took >= drainTimeout {
					t.Errorf("the run took %v: it waited for the child", took)
				}
				data, _ := os.ReadFile(pidFile)
				pid, err := strconv.Atoi(strings.TrimSpace(string(data)))
				if err != nil {
					t.Fatalf("pid file: %q", data)
				}
				for range 50 {
					if syscall.Kill(pid, 0) != nil {
						return
					}
					time.Sleep(20 * time.Millisecond)
				}
				_ = syscall.Kill(pid, syscall.SIGKILL)
				t.Errorf("the detached child (pid %d) survived", pid)
			})
		}
	}
}

// Memory that processes share after a fork counts once.
func TestSharedMemoryCountsOnce(t *testing.T) {
	py := needPython(t)
	script := "import os, time\nx = bytearray(100 << 20)\nfor i in range(0, len(x), 4096): x[i] = 1\n" +
		"for _ in range(4):\n    if os.fork() == 0:\n        time.sleep(1)\n        os._exit(0)\nfor _ in range(4): os.wait()\n"
	for name, r := range runners(t) {
		t.Run(name, func(t *testing.T) {
			res, err := r.Run(context.Background(), Spec{Args: []string{py, "-c", script}, MeasurePeak: true, MemoryLimitBytes: 256 << 20})
			if err != nil || res.MemoryExceeded || res.ExitCode != 0 {
				t.Fatalf("result %+v, %v", res, err)
			}
		})
	}
}

// A run's usage counts its processes' memory, and a cgroup run leaves no cgroup behind.
func TestTreeUsageAndCleanup(t *testing.T) {
	py := needPython(t)
	for name, r := range runners(t) {
		t.Run(name, func(t *testing.T) {
			w := watched{}
			stdin := w.stdin(t)
			done := make(chan struct{})
			go func() {
				defer close(done)
				_, err := r.Run(context.Background(), Spec{
					Args:             []string{py, "-c", "import sys\nx = bytearray(40 << 20)\nfor i in range(0, len(x), 4096): x[i] = 1\nsys.stdin.read()\n"},
					Stdin:            stdin,
					Watch:            w.watch,
					MemoryLimitBytes: 256 << 20,
				})
				if err != nil {
					t.Error(err)
				}
			}()
			w.reaching(t, func(u Usage) bool { return u.MemoryBytes >= 30<<20 })
			w.release()
			<-done
			if r.cgroups != nil {
				runs, _ := filepath.Glob(filepath.Join(r.cgroups.dir, "run-*"))
				if len(runs) != 0 {
					t.Fatalf("cgroups left behind: %v", runs)
				}
			}
		})
	}
}
