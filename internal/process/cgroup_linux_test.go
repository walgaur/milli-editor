package process

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"milli/internal/testenv"
)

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
