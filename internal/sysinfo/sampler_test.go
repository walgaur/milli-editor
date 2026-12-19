package sysinfo

import (
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"milli/internal/api"
)

func TestSample(t *testing.T) {
	dir := t.TempDir()
	s := NewSampler(func() string { return dir }, nil)
	var prev *cpuTimes
	cpuPercent(&prev) // the CPU baseline
	time.Sleep(100 * time.Millisecond)
	folder := folderSize(dir, folderBudget)
	s.folder = &folder
	st := s.sample(&prev)
	if st.CPU.Cores <= 0 || st.CPU.Percent < 0 || st.CPU.Percent > 100 {
		t.Fatalf("cpu = %+v", st.CPU)
	}
	if st.Memory.Total == 0 || st.Memory.Used > st.Memory.Total || st.Memory.Percent <= 0 {
		t.Fatalf("memory = %+v", st.Memory)
	}
	if st.Folder == nil || st.Folder.Path != dir || st.Folder.Bytes != 0 || st.Folder.Files != 0 {
		t.Fatalf("folder = %+v", st.Folder)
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
	if _, ok := s.pub.Last(); !ok {
		t.Fatal("stopped while a subscriber remains")
	}
	cancel2()
	if _, ok := s.pub.Last(); ok {
		t.Fatal("still sampling without subscribers")
	}
}

// The folder is measured again when files in it change (no sooner than folderInterval),
// not on every sample.
func TestFolderMeasuredAgainOnChange(t *testing.T) {
	dir := t.TempDir()
	s := NewSampler(func() string { return dir }, nil)
	waitMeasured := func() *api.FolderStats {
		t.Helper()
		for range 200 {
			s.mu.Lock()
			f, busy := s.folder, s.measuring
			s.mu.Unlock()
			if f != nil && !busy {
				return f
			}
			s.folderStats()
			time.Sleep(5 * time.Millisecond)
		}
		t.Fatal("the folder was never measured")
		return nil
	}
	s.folderStats()
	first := waitMeasured()
	if err := os.WriteFile(filepath.Join(dir, "new.txt"), make([]byte, 100), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := waitMeasured(); got.Bytes != first.Bytes {
		t.Fatalf("measured again without a change: %+v", got)
	}
	s.mu.Lock()
	s.dirty, s.folderAt = true, time.Now().Add(-folderInterval) // files changed, a while ago
	s.mu.Unlock()
	s.folderStats()
	if got := waitMeasured(); got.Bytes != 100 {
		t.Fatalf("not measured again after a change: %+v", got)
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

// The folder is measured again by how long measuring takes, and a folder too big to
// measure in full rarely.
func TestMeasureDue(t *testing.T) {
	full, partial := api.FolderStats{}, api.FolderStats{Partial: true}
	for _, c := range []struct {
		name  string
		last  api.FolderStats
		took  time.Duration
		age   time.Duration
		dirty bool
		want  bool
	}{
		{"changed, quick to measure", full, 50 * time.Millisecond, 11 * time.Second, true, true},
		{"changed, too soon", full, 50 * time.Millisecond, 5 * time.Second, true, false},
		{"unchanged, a minute on", full, 50 * time.Millisecond, time.Minute, false, true},
		{"changed, but slow to measure", full, 2 * time.Second, 30 * time.Second, true, false},
		{"slow, long enough after", full, 2 * time.Second, 41 * time.Second, true, true},
		{"too big, a minute on", partial, 3 * time.Second, 2 * time.Minute, true, false},
		{"too big, ten minutes on", partial, 3 * time.Second, 10 * time.Minute, false, true},
	} {
		if got := measureDue(c.last, c.took, c.age, c.dirty); got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}
