package server

import (
	"context"
	"errors"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"milli/internal/api"
	"milli/internal/language"
	"milli/internal/process"
	"milli/internal/runner"
	"milli/internal/settings"
	"milli/internal/terminal"
	"milli/internal/testenv"
	"milli/internal/toolchain"
)

// When Milli stops, nothing it started is left running: a program still going and a
// terminal's shell are both gone once Serve returns (with the real runner and terminals).
func TestShutdownStopsProgramsAndTerminals(t *testing.T) {
	if _, err := exec.LookPath("python3"); err != nil {
		testenv.Need(t, "python3", "python3 not installed")
	}
	dir := t.TempDir()
	s, _ := newTestServerWith(t, func(cfg *Config, store *settings.Store) {
		run, err := runner.New(runner.Config{
			Languages: language.MustDefault(),
			Detector:  toolchain.NewDetector(time.Minute),
			Settings:  store,
			Process:   process.NewRunner(process.Options{}),
			TempRoot:  filepath.Join(dir, "runs"),
		})
		if err != nil {
			t.Fatal(err)
		}
		cfg.Runner = run
		cfg.Terminals = terminal.NewManager(nil)
	})

	// Each writes its process id, then waits for ever.
	programPID := filepath.Join(dir, "program.pid")
	_, err := s.cfg.Runner.Start(s.runCtx, runner.Request{
		FileName: "forever.py",
		Content:  "import os, time\nopen(" + strconv.Quote(programPID) + ", 'w').write(str(os.getpid()))\nwhile True: time.sleep(0.1)\n",
		Client:   "tab-1",
	}, func(api.RunEvent) {})
	if err != nil {
		t.Fatal(err)
	}
	shellPID := filepath.Join(dir, "shell.pid")
	if _, err := s.cfg.Terminals.Start(terminal.Spec{
		Shell: []string{"/bin/sh", "-c", "echo $$ > " + shellPID + "; exec sleep 1000"},
		Dir:   dir,
		Cols:  80,
		Rows:  24,
	}); err != nil {
		t.Fatal(err)
	}
	pids := []int{waitForPID(t, programPID), waitForPID(t, shellPID)}
	for _, pid := range pids {
		if !alive(pid) {
			t.Fatalf("process %d isn't running before Milli stops", pid)
		}
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- s.Serve(ctx, []net.Listener{ln}, nil) }()
	cancel()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	for _, pid := range pids {
		for deadline := time.Now().Add(5 * time.Second); alive(pid); time.Sleep(20 * time.Millisecond) {
			if time.Now().After(deadline) {
				t.Fatalf("process %d still running after Milli stopped", pid)
			}
		}
	}
}

// waitForPID reads the process id a test program wrote to file.
func waitForPID(t *testing.T, file string) int {
	t.Helper()
	for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		data, _ := os.ReadFile(file)
		if pid, err := strconv.Atoi(strings.TrimSpace(string(data))); err == nil && pid > 0 {
			return pid
		}
		if time.Now().After(deadline) {
			t.Fatalf("%s: no process id written", filepath.Base(file))
		}
	}
}

// alive reports whether a process exists and hasn't ended (a zombie waiting to be
// reaped counts as ended).
func alive(pid int) bool {
	if err := syscall.Kill(pid, 0); errors.Is(err, syscall.ESRCH) {
		return false
	}
	data, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
	if err != nil {
		return false
	}
	_, after, _ := strings.Cut(string(data), ") ")
	return !strings.HasPrefix(after, "Z")
}
