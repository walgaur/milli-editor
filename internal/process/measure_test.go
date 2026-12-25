package process

import (
	"bytes"
	"context"
	"os/exec"
	"strings"
	"testing"
	"time"

	"milli/internal/testenv"
)

const mib = 1 << 20

func runMeasured(t *testing.T, args ...string) (Result, string) {
	t.Helper()
	var out, errs bytes.Buffer
	res, err := NewRunner(Options{}).Run(context.Background(), Spec{Args: args, Stdout: &out, Stderr: &errs, MeasurePeak: true, MemoryLimitBytes: 1 << 30})
	if err != nil {
		t.Fatalf("run %v: %v", args, err)
	}
	return res, out.String() + errs.String()
}

// The peak is the program's own, not milli's: a large milli doesn't make a small program
// look large.
func TestPeakMemoryIsTheProgramsOwn(t *testing.T) {
	ballast := make([]byte, 200*mib)
	for i := range ballast {
		ballast[i] = 1
	}
	res, _ := runMeasured(t, "true")
	if res.PeakMemoryBytes <= 0 || (res.PeakMemoryBytes > 6*mib && !raceOn) || !res.PeakMemoryAtMost {
		t.Errorf("true: peak %.1f MB (at most: %v), want under a few MB", float64(res.PeakMemoryBytes)/mib, res.PeakMemoryAtMost)
	}
	_ = ballast[len(ballast)-1]
}

func TestPeakMemoryOfABigProgram(t *testing.T) {
	py, err := exec.LookPath("python3")
	if err != nil {
		testenv.Need(t, "python3", "python3 not installed")
	}
	// 80 MB held briefly, then freed: the peak still counts it.
	res, out := runMeasured(t, py, "-c", "x = bytearray(80_000_000)\nfor i in range(0, len(x), 4096): x[i] = 1\ndel x\nprint('ok')")
	if strings.TrimSpace(out) != "ok" || res.ExitCode != 0 {
		t.Fatalf("exit %d, output %q", res.ExitCode, out)
	}
	if got := res.PeakMemoryBytes / mib; got < 76 || got > 120 || res.PeakMemoryAtMost {
		t.Errorf("peak %d MB (at most: %v), want about 80 MB plus Python", got, res.PeakMemoryAtMost)
	}
}

func TestMeasuredRunKeepsExitStatusAndInput(t *testing.T) {
	res, _ := runMeasured(t, "sh", "-c", "exit 3")
	if res.ExitCode != 3 || res.Signal != "" {
		t.Errorf("exit 3: got code %d signal %q", res.ExitCode, res.Signal)
	}
	res, _ = runMeasured(t, "sh", "-c", "kill -SEGV $$")
	if res.ExitCode != 139 || res.Signal != "segmentation fault" {
		t.Errorf("segfault: got code %d signal %q", res.ExitCode, res.Signal)
	}
	if res.PeakMemoryBytes <= 0 {
		t.Error("a crashed program still has a peak")
	}

	var out bytes.Buffer
	res, err := NewRunner(Options{}).Run(context.Background(), Spec{Args: []string{"cat"}, Stdin: strings.NewReader("hello\n"), Stdout: &out, MeasurePeak: true})
	if err != nil || out.String() != "hello\n" || res.ExitCode != 0 {
		t.Errorf("stdin: %v %q %d", err, out.String(), res.ExitCode)
	}

	if _, err := NewRunner(Options{}).Run(context.Background(), Spec{Args: []string{"/nowhere/program"}, MeasurePeak: true}); err == nil {
		t.Error("a missing program must fail to start")
	}
}

// Stopping a measured program kills the helper and the program, and reports no peak.
func TestMeasuredRunStops(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	start := time.Now()
	res, err := NewRunner(Options{}).Run(ctx, Spec{Args: []string{"sleep", "30"}, MeasurePeak: true})
	if err != nil {
		t.Fatal(err)
	}
	if !res.Killed || res.PeakMemoryBytes != 0 || time.Since(start) > 5*time.Second {
		t.Errorf("killed %v, peak %d, took %v", res.Killed, res.PeakMemoryBytes, time.Since(start))
	}
}

// The run time is the program's, without the helper's start-up.
func TestMeasuredRunTime(t *testing.T) {
	res, _ := runMeasured(t, "sleep", "0.2")
	if res.Duration < 190*time.Millisecond || res.Duration > 600*time.Millisecond {
		t.Errorf("duration %v", res.Duration)
	}
}

func TestParseReport(t *testing.T) {
	rep, ok := parseReport(strings.NewReader("done 139 segmentation_fault 1500000 4194304 3145728\n"))
	if !ok || rep.exitCode != 139 || rep.signal != "segmentation fault" || rep.duration != 1500*time.Microsecond || rep.peakBytes != 4<<20 || rep.floorBytes != 3<<20 {
		t.Errorf("got %+v %v", rep, ok)
	}
	if rep, ok := parseReport(strings.NewReader("error exec format error\n")); !ok || rep.startErr != "exec format error" {
		t.Errorf("error: %+v %v", rep, ok)
	}
	for _, bad := range []string{"", "done 0 - 1 2", "done 0 - 1 2 3", "done x - 1 2 3\n"} {
		if _, ok := parseReport(strings.NewReader(bad)); ok {
			t.Errorf("%q parsed", bad)
		}
	}
}
