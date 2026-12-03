package instance

import (
	"errors"
	"os"
	"testing"
)

func TestOneServerPerDir(t *testing.T) {
	dir := t.TempDir()
	if _, running := Running(dir); running {
		t.Fatal("Running before anything started")
	}

	first, err := Acquire(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := first.Record(Info{Port: 7070}); err != nil {
		t.Fatal(err)
	}

	info, running := Running(dir)
	if !running || info.Port != 7070 || info.PID != os.Getpid() {
		t.Fatalf("Running = %+v, %v; want port 7070, our pid, true", info, running)
	}

	_, err = Acquire(dir)
	var re *RunningError
	if !errors.As(err, &re) {
		t.Fatalf("second Acquire: err = %v, want *RunningError", err)
	}
	if re.Info.Port != 7070 {
		t.Errorf("RunningError.Info = %+v, want port 7070", re.Info)
	}

	first.Release()
	if _, running := Running(dir); running {
		t.Error("Running after Release")
	}
	again, err := Acquire(dir)
	if err != nil {
		t.Fatalf("Acquire after Release: %v", err)
	}
	again.Release()
}

func TestRunningBeforeRecord(t *testing.T) {
	dir := t.TempDir()
	l, err := Acquire(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer l.Release()
	info, running := Running(dir)
	if !running || info != (Info{}) {
		t.Fatalf("Running = %+v, %v; want zero info, true", info, running)
	}
	if got := (&RunningError{}).Error(); got != "already running" {
		t.Errorf("Error() = %q", got)
	}
}
