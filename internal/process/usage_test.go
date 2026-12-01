package process

import (
	"context"
	"errors"
	"os/exec"
	"runtime"
	"sync"
	"testing"
	"time"
)

func TestUsageProbe(t *testing.T) {
	if runtime.GOOS != "linux" && runtime.GOOS != "darwin" && runtime.GOOS != "windows" {
		t.Skip("usage is not measured on this OS")
	}
	py, err := exec.LookPath("python3")
	if err != nil {
		t.Skip("python3 not installed")
	}
	// ~60 MB resident and a busy CPU for a moment.
	script := "import time\nx = bytearray(60_000_000)\nfor i in range(0, len(x), 4096): x[i] = 1\nt = time.time()\nwhile time.time() - t < 1.2: pass\n"
	var mu sync.Mutex
	var probe func() (Usage, error)
	done := make(chan Result, 1)
	go func() {
		res, err := NewRunner().Run(context.Background(), Spec{
			Args: []string{py, "-c", script},
			Watch: func(p func() (Usage, error)) {
				mu.Lock()
				probe = p
				mu.Unlock()
			},
		})
		if err != nil {
			t.Error(err)
		}
		done <- res
	}()
	time.Sleep(900 * time.Millisecond)
	mu.Lock()
	p := probe
	mu.Unlock()
	if p == nil {
		t.Fatal("Watch was not called")
	}
	u, err := p()
	if err != nil {
		t.Fatal(err)
	}
	if u.MemoryBytes < 50_000_000 || u.CPUTime < 300*time.Millisecond {
		t.Fatalf("usage = %+v", u)
	}
	<-done
	if _, err := p(); !errors.Is(err, ErrFinished) {
		t.Fatalf("probe after Run returned: %v", err)
	}
}
