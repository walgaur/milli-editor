package sysinfo

import (
	"context"
	"os"
	"os/exec"
	"strconv"
	"path/filepath"
	"testing"
	"time"

	"milli/internal/api"
	"milli/internal/language"
	"milli/internal/process"
	"milli/internal/runner"
	"milli/internal/settings"
	"milli/internal/toolchain"
)

type staticSettings struct{ st api.Settings }

func (s staticSettings) Settings() (api.Settings, error) { return s.st, nil }

func TestSnapshot(t *testing.T) {
	dir := t.TempDir()
	s := NewSampler(func() string { return dir }, nil)
	st := s.Snapshot()
	if st.CPU.Cores <= 0 || st.CPU.Percent < 0 || st.CPU.Percent > 100 {
		t.Fatalf("cpu = %+v", st.CPU)
	}
	if st.Memory.Total == 0 || st.Memory.Used > st.Memory.Total || st.Memory.Percent <= 0 {
		t.Fatalf("memory = %+v", st.Memory)
	}
	if st.Folder == nil || st.Folder.Path != dir || st.Folder.Bytes != 0 || st.Folder.Files != 0 {
		t.Fatalf("folder = %+v", st.Folder)
	}
	if st.Runs == nil || len(st.Runs) != 0 {
		t.Fatalf("runs = %v", st.Runs)
	}
}

func TestSubscribeSamplesOnlyWhileSubscribed(t *testing.T) {
	s := NewSampler(func() string { return t.TempDir() }, nil)
	ch1, cancel1 := s.Subscribe()
	ch2, cancel2 := s.Subscribe()
	for _, ch := range []<-chan api.SystemStats{ch1, ch2} {
		select {
		case st := <-ch:
			if st.Memory.Total == 0 {
				t.Fatalf("sample = %+v", st)
			}
		case <-time.After(3 * time.Second):
			t.Fatal("no sample")
		}
	}
	cancel1()
	cancel1() // idempotent
	s.mu.Lock()
	running := s.stop != nil
	s.mu.Unlock()
	if !running {
		t.Fatal("stopped while a subscriber remains")
	}
	cancel2()
	s.mu.Lock()
	running = s.stop != nil
	s.mu.Unlock()
	if running {
		t.Fatal("still sampling without subscribers")
	}
}

func TestRunningProgramUsage(t *testing.T) {
	if _, err := exec.LookPath("python3"); err != nil {
		t.Skip("python3 not installed")
	}
	langs := language.MustDefault()
	st := settings.Defaults(langs.DefaultFlags())
	st.Limits.MemoryLimitMB = 512
	r, err := runner.New(runner.Config{
		Languages: langs,
		Detector:  toolchain.NewDetector(time.Minute),
		Settings:  staticSettings{st},
		Process:   process.NewRunner(),
		TempRoot:  filepath.Join(t.TempDir(), "runs"),
	})
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		r.RunBuffered(context.Background(), runner.Request{
			FileName: "spin.py",
			Content:  "import time\nt = time.time()\nwhile time.time() - t < 2: pass\n",
		})
	}()
	s := NewSampler(func() string { return "" }, r)
	deadline := time.Now().Add(10 * time.Second)
	var got []api.RunUsage
	for time.Now().Before(deadline) {
		time.Sleep(400 * time.Millisecond)
		got = s.Snapshot().Runs
		if len(got) == 1 && got[0].ElapsedMs > 500 {
			break
		}
	}
	if len(got) != 1 || got[0].File != "spin.py" || got[0].Phase != api.PhaseRunning ||
		got[0].MemoryBytes <= 0 || got[0].MemoryLimitBytes != 512<<20 || got[0].CPUPercent < 30 {
		t.Fatalf("runs = %+v", got)
	}
	<-done
	if runs := s.Snapshot().Runs; len(runs) != 0 {
		t.Fatalf("finished run still listed: %+v", runs)
	}
}

func TestFolderSize(t *testing.T) {
	dir := t.TempDir()
	write := func(rel string, size int) {
		t.Helper()
		p := filepath.Join(dir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, make([]byte, size), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("a.cpp", 1000)
	write("graphs/bfs.cpp", 2500)
	write(".git/objects/x", 500)
	outside := filepath.Join(t.TempDir(), "big")
	if err := os.WriteFile(outside, make([]byte, 1<<20), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(dir, "link")); err != nil {
		t.Fatal(err)
	}
	st := folderSize(dir, time.Second)
	if st.Bytes != 4000 || st.Files != 3 || st.Partial || st.Path != dir {
		t.Fatalf("folder = %+v (symlinks must not be followed)", st)
	}

	for i := range 600 {
		write(filepath.Join("many", strconv.Itoa(i)), 1)
	}
	if st := folderSize(dir, 0); !st.Partial || st.Files >= 603 {
		t.Fatalf("budget not applied: %+v", st)
	}
}

func TestFolderMeasuredInBackground(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "a"), make([]byte, 123), 0o644); err != nil {
		t.Fatal(err)
	}
	s := NewSampler(func() string { return dir }, nil)
	if f := s.folderStats(); f != nil {
		t.Fatalf("first call must not block on the walk: %+v", f)
	}
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if f := s.folderStats(); f != nil {
			if f.Bytes != 123 || f.Files != 1 {
				t.Fatalf("folder = %+v", f)
			}
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("folder never measured")
}
