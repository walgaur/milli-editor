package toolchain

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"milli/internal/testenv"
)

// A version program that leaves a child holding its output (a wrapper script that starts
// something in the background) doesn't hold up the scan.
func TestVersionChildHoldingOutput(t *testing.T) {
	p := filepath.Join(t.TempDir(), "python3")
	script := "#!/bin/sh\n(sleep 30 &)\necho 'Python 3.12.1'\n"
	if err := os.WriteFile(p, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	line, ok, timedOut := runVersion(context.Background(), []string{p, "--version"})
	if !ok || timedOut || line != "Python 3.12.1" {
		t.Fatalf("runVersion = %q, %v, %v", line, ok, timedOut)
	}
	if took := time.Since(start); took > 3*time.Second {
		t.Fatalf("took %v", took)
	}
}

// A version command that timed out (a slow first start) is asked again next time, not
// remembered as not answering.
func TestVersionTimeoutIsntKept(t *testing.T) {
	sleep, err := exec.LookPath("sleep")
	if err != nil {
		testenv.Need(t, "sleep", "no sleep")
	}
	bin, home := isolate(t)
	marker := filepath.Join(home, "slow-once")
	script := "#!/bin/sh\nif [ ! -e " + marker + " ]; then : > " + marker + "; " + sleep + " 5; fi\necho 'Python 3.12.1'\n"
	if err := os.WriteFile(filepath.Join(bin, "python3.12"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	old := versionTimeout
	versionTimeout = 300 * time.Millisecond
	t.Cleanup(func() { versionTimeout = old })
	d := NewDetector(0)
	if got := labels(d.Find(context.Background(), pyDef, nil, nil)); len(got) != 0 {
		t.Fatalf("first scan (timed out) = %v", got)
	}
	if got := labels(d.Find(context.Background(), pyDef, nil, nil)); len(got) != 1 || got[0] != "3.12.1" {
		t.Fatalf("second scan = %v", got)
	}
}

// A version check doesn't run where Milli was started: `go version` would read a go.mod there.
func TestRunVersionFolder(t *testing.T) {
	t.Chdir(t.TempDir())
	if line, ok, _ := runVersion(context.Background(), []string{"/bin/sh", "-c", "pwd -P"}); !ok || line != "/" {
		t.Fatalf("it ran in %q", line)
	}
}
