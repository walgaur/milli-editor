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
	"testing"
	"time"

	"milli/internal/testenv"
)

// A run cgroup left from before a crash (not removed yet) doesn't make the next run fail:
// its name is skipped.
func TestRunCgroupNameTaken(t *testing.T) {
	r := cgroupRunner()
	if r == nil {
		testenv.Need(t, "cgroups", noCgroups())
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

// A run may have half of the processes and threads Milli shares with it, and one that starts
// them without end gets an error itself.
func TestRunPidsLimit(t *testing.T) {
	for shared, want := range map[string]string{"18760\n": "9380", "max\n": "8192", "": "8192", "1\n": "1"} {
		if got := runPids(shared); got != want {
			t.Errorf("runPids(%q) = %s, want %s", shared, got, want)
		}
	}
	r := cgroupRunner()
	if r == nil {
		testenv.Need(t, "cgroups", noCgroups())
	}
	tr, err := r.cgroups.newTree(0)
	if err != nil {
		t.Fatal(err)
	}
	set, err := os.ReadFile(filepath.Join(tr.(*cgroupTree).dir, "pids.max"))
	tr.close()
	if err != nil {
		testenv.Need(t, "pids controller", err.Error())
	}
	if got := strings.TrimSpace(string(set)); got != r.cgroups.pids {
		t.Errorf("pids.max is %s, want %s", got, r.cgroups.pids)
	}

	py := needPython(t)
	few := &Runner{cgroups: &cgroupRoot{dir: r.cgroups.dir, pids: "20"}}
	script := `import os, threading, time
n = 0
try:
    while n < 100:
        threading.Thread(target=time.sleep, args=(5,), daemon=True).start()
        n += 1
except RuntimeError:
    pass
os._exit(n)`
	res, err := few.Run(context.Background(), Spec{Args: []string{py, "-c", script}})
	if err != nil {
		t.Fatal(err)
	}
	if res.ExitCode < 10 || res.ExitCode >= 20 {
		t.Errorf("started %d threads with a limit of 20", res.ExitCode)
	}
}

// A leftover cgroup with processes still in it is killed, emptied and removed (removed at
// once it would still be busy, and stay).
func TestRemoveCgroupWithProcesses(t *testing.T) {
	r := cgroupRunner()
	if r == nil {
		testenv.Need(t, "cgroups", noCgroups())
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
