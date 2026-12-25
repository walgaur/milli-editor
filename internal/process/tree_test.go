package process

import (
	"context"
	"errors"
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

var cgroupRunnerOnce = sync.OnceValue(func() *Runner {
	if r := NewRunner(Options{Cgroups: true}); r.UsesCgroups() {
		return r
	}
	return nil
})

func cgroupRunner() *Runner { return cgroupRunnerOnce() }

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

// A run cgroup left from before a crash (not removed yet) doesn't make the next run fail:
// its name is skipped.
func TestRunCgroupNameTaken(t *testing.T) {
	r := cgroupRunner()
	if r == nil {
		testenv.Need(t, "cgroups", "cgroups aren't available here (a user systemd is needed)")
	}
	next := filepath.Join(r.cgroups.dir, fmt.Sprintf("run-%d", r.cgroups.runs.Load()+1))
	if err := os.Mkdir(next, 0o755); err != nil {
		t.Fatal(err)
	}
	defer os.Remove(next)
	tr, err := r.cgroups.newTree(0)
	if err != nil {
		t.Fatalf("a taken name: %v", err)
	}
	defer tr.close()
	if got := tr.(*cgroupTree).dir; got == next {
		t.Fatalf("used the taken %s", got)
	}
}

// A leftover cgroup with processes still in it is killed, emptied and removed (removed at
// once it would still be busy, and stay).
func TestRemoveCgroupWithProcesses(t *testing.T) {
	r := cgroupRunner()
	if r == nil {
		testenv.Need(t, "cgroups", "cgroups aren't available here (a user systemd is needed)")
	}
	dir := filepath.Join(r.cgroups.dir, fmt.Sprintf("leftover-%d", os.Getpid()))
	if err := os.Mkdir(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	defer os.Remove(dir)
	cmd := exec.Command("sleep", "30")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	if err := os.WriteFile(filepath.Join(dir, "cgroup.procs"), []byte(strconv.Itoa(cmd.Process.Pid)), 0); err != nil {
		_ = cmd.Process.Kill()
		t.Fatal(err)
	}
	removeCgroup(dir)
	if _, err := os.Stat(dir); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("the cgroup is still there: %v", err)
	}
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		_ = cmd.Process.Kill()
		t.Fatal("its process is still running")
	}
}
