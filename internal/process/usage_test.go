package process

import (
	"context"
	"errors"
	"io"
	"os/exec"
	"sync"
	"testing"
	"time"

	"milli/internal/testenv"
)

func TestUsageProbe(t *testing.T) {
	py, err := exec.LookPath("python3")
	if err != nil {
		testenv.Need(t, "python3", "python3 not installed")
	}
	// ~60 MB resident and half a second of CPU, then it waits for its input to end.
	script := "import sys, time\nx = bytearray(60_000_000)\nfor i in range(0, len(x), 4096): x[i] = 1\n" +
		"while time.process_time() < 0.5: pass\nsys.stdin.read()\n"
	w := watched{}
	stdin := w.stdin(t)
	done := make(chan Result, 1)
	go func() {
		res, err := NewRunner(Options{}).Run(context.Background(), Spec{Args: []string{py, "-c", script}, Stdin: stdin, Watch: w.watch})
		if err != nil {
			t.Error(err)
		}
		done <- res
	}()
	w.reaching(t, func(u Usage) bool { return u.MemoryBytes >= 50_000_000 && u.CPUTime >= 300*time.Millisecond })
	w.release()
	<-done
	if _, err := w.probe()(); !errors.Is(err, ErrFinished) {
		t.Fatalf("probe after Run returned: %v", err)
	}
}

// watched is a run's usage probe (its Spec.Watch), and its stdin: the test programs wait
// for their input to end, so they can't finish before they're measured, however slowly a
// loaded machine gets them going.
type watched struct {
	mu    sync.Mutex
	p     func() (Usage, error)
	close func()
}

func (w *watched) watch(p func() (Usage, error)) {
	w.mu.Lock()
	w.p = p
	w.mu.Unlock()
}

func (w *watched) probe() func() (Usage, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.p
}

// stdin is the program's input; release (or the end of the test) ends it.
func (w *watched) stdin(t *testing.T) io.Reader {
	r, pw := io.Pipe()
	w.close = func() { pw.Close() }
	t.Cleanup(w.close)
	return r
}

func (w *watched) release() { w.close() }

// reaching polls the usage until ok says it's there (or fails after 20 s).
func (w *watched) reaching(t *testing.T, ok func(Usage) bool) Usage {
	t.Helper()
	var u Usage
	for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		if p := w.probe(); p != nil {
			var err error
			if u, err = p(); err != nil {
				t.Fatal(err)
			}
			if ok(u) {
				return u
			}
		}
		if time.Now().After(deadline) {
			t.Fatalf("the usage didn't get there in 20 s: %+v", u)
		}
	}
}
