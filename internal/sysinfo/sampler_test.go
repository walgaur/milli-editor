package sysinfo

import (
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"milli/internal/api"
)

func TestSnapshot(t *testing.T) {
	dir := t.TempDir()
	s := NewSampler(func() string { return dir })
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
}

func TestSubscribeSamplesOnlyWhileSubscribed(t *testing.T) {
	s := NewSampler(func() string { return t.TempDir() })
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
	s := NewSampler(func() string { return dir })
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
