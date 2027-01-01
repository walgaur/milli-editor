package process

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"milli/internal/testenv"
)

// A program that signals its whole process group (to end its workers, say) doesn't end
// Milli's helper with it.
func TestProgramSignalsItsOwnGroup(t *testing.T) {
	py, err := exec.LookPath("python3")
	if err != nil {
		testenv.Need(t, "python3", "python3 not installed")
	}
	for _, sig := range []string{"SIGTERM", "SIGINT", "SIGHUP"} {
		res, out := runMeasured(t, py, "-c", "import os, signal\nsignal.signal(signal."+sig+", lambda *a: None)\nos.killpg(0, signal."+sig+")\nprint('ALLDONE')")
		if res.ExitCode != 0 || res.Signal != "" || strings.TrimSpace(out) != "ALLDONE" {
			t.Errorf("%s: exit %d, signal %q, output %q", sig, res.ExitCode, res.Signal, out)
		}
	}
	// The signals still work on the program itself.
	if res, _ := runMeasured(t, "sh", "-c", "kill -TERM $$; sleep 5"); res.ExitCode != 143 {
		t.Errorf("a program that gets SIGTERM: exit %d, want 143", res.ExitCode)
	}
}

// A crash doesn't write a core dump (see noCoreDump).
func TestNoCoreDump(t *testing.T) {
	_, out := runMeasured(t, "cat", "/proc/self/limits")
	for line := range strings.Lines(out) {
		if rest, ok := strings.CutPrefix(line, "Max core file size"); ok {
			if f := strings.Fields(rest); f[0] != "1" && f[1] != "0" {
				t.Errorf("core limit: %s", line)
			}
			return
		}
	}
	t.Errorf("no core limit in %q", out)
}

// After an upgrade, the Milli still running starts its helper from its own program, not from
// the new file that took its place (or the one that's gone).
func TestHelperAfterTheProgramFileIsReplaced(t *testing.T) {
	if os.Getenv("MILLI_TEST_REPLACED") != "" {
		self, err := os.Executable()
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Remove(self); err != nil {
			t.Fatal(err)
		}
		gone, _ := runMeasured(t, "sh", "-c", "exit 3")
		if err := os.WriteFile(self, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
			t.Fatal(err)
		}
		replaced, _ := runMeasured(t, "sh", "-c", "exit 4")
		fmt.Printf("exits: %d %d\n", gone.ExitCode, replaced.ExitCode)
		return
	}
	copied := filepath.Join(t.TempDir(), "program")
	from, err := os.Open(os.Args[0])
	if err != nil {
		t.Fatal(err)
	}
	defer from.Close()
	to, err := os.OpenFile(copied, os.O_CREATE|os.O_WRONLY, 0o755)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.Copy(to, from); err != nil {
		t.Fatal(err)
	}
	to.Close()
	cmd := exec.Command(copied, "-test.run=^TestHelperAfterTheProgramFileIsReplaced$", "-test.v")
	cmd.Env = append(os.Environ(), "MILLI_TEST_REPLACED=1")
	out, err := cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(out), "exits: 3 4") {
		t.Errorf("%v:\n%s", err, out)
	}
}
