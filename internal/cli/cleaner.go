package cli

import (
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"os/signal"
	"runtime/debug"
	"strconv"
	"syscall"
	"time"

	"golang.org/x/sys/unix"

	"milli/internal/process"
	"milli/internal/settings"
	"milli/internal/testcases"
	"milli/internal/workspace"
)

// Temporary files go when Milli ends, however it ends: a crash or `kill -9` gives Milli no
// chance to delete them, and it may never be started again. So the temporary folder gets a
// cleaner: a small process (Milli's own program, re-run with cleanerArg) that waits for
// Milli to end and then deletes what's left.
//
// Milli restarting in place as a new version keeps its process id, so its cleaner keeps
// waiting. The cleaner also holds a lock on the folder: the system's cleaner of /tmp
// (systemd-tmpfiles) leaves a locked folder alone, however long Milli runs.
//
// Like internal/process's helper, it is dispatched before main runs, so that it works the
// same when the running program is a test.
const cleanerArg = "__milli_clean_up__"

// cleanerLockTries is how often, every 100 ms, the cleaner tries to lock the folder: the
// system's cleaner locks it for a moment too. Longer, and it's another Milli cleaner's.
const cleanerLockTries = 20

func init() {
	if len(os.Args) == 4 && os.Args[1] == cleanerArg {
		pid, err := strconv.Atoi(os.Args[2])
		if err != nil {
			os.Exit(2)
		}
		cleanerMain(pid, os.Args[3])
		os.Exit(0)
	}
}

// startCleaner starts the cleaner of the temporary folder base. If it has one (Milli
// restarted in place), the new one ends by itself.
func startCleaner(base string) error {
	self, err := process.OwnProgram()
	if err != nil {
		return err
	}
	cmd := exec.Command(self, cleanerArg, strconv.Itoa(os.Getpid()), base)
	cmd.Args[0] = "milli"
	cmd.Dir = "/"                                        // holds no folder in use
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true} // the terminal's Ctrl+C and hang-up aren't for it
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("start the cleaner of the temporary files: %w", err)
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

// cleanerMain waits for the Milli with process id pid to end, and deletes its temporary
// files in base.
func cleanerMain(pid int, base string) {
	// It ends right after Milli, so a signal to end both (a logout) mustn't end it first.
	signal.Ignore(syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP, syscall.SIGQUIT)
	_ = os.WriteFile("/proc/self/comm", []byte("milli-cleaner"), 0) // its name in `ps`; "exe" otherwise
	lock, err := os.Open(base)
	if err != nil {
		return
	}
	defer lock.Close()
	for try := 0; unix.Flock(int(lock.Fd()), unix.LOCK_EX|unix.LOCK_NB) != nil; try++ {
		if try == cleanerLockTries {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	debug.FreeOSMemory() // it may wait for weeks
	waitForParent(pid)
	if workspace.DeleteTemporary(base, pid) == nil {
		forgetTemporary(slog.New(slog.DiscardHandler))
	}
}

// waitForParent returns once this process's parent, pid, has ended.
func waitForParent(pid int) {
	fd, err := unix.PidfdOpen(pid, 0)
	if err != nil { // before Linux 5.3
		fd = -1 // poll ignores it: just the timeout
	} else {
		defer unix.Close(fd)
	}
	for os.Getppid() == pid { // a parent that ended isn't the parent any more
		timeout := -1
		if fd < 0 {
			timeout = 1000
		}
		if n, _ := unix.Poll([]unix.PollFd{{Fd: int32(fd), Events: unix.POLLIN}}, timeout); n > 0 {
			time.Sleep(20 * time.Millisecond)
		}
	}
}

// forgetTemporary deletes what Milli keeps elsewhere about temporary files that are gone:
// their test cases, their open tabs and STDIN texts.
func forgetTemporary(log *slog.Logger) {
	if cases, err := testcases.OpenDefault(log); err == nil {
		cases.DeleteWhere(workspace.TemporaryGone)
	}
	if dir, err := settings.DefaultStateDir(); err == nil {
		if err := settings.ForgetTemporary(dir); err != nil {
			log.Warn("couldn't delete what was open in the temporary files", "err", err)
		}
	}
}
