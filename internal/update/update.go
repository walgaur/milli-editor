// Package update notices when the milli program file is replaced while Milli runs: a
// package upgrade (dnf, apt), a new build, a new copy in ~/.local/bin. A running program
// keeps running the old version from memory, and a package only restarts the services it
// ships itself, not Milli's own user service or the tray, so they restart themselves: the
// server once no program of the user's is running, the tray at once.
package update

import (
	"context"
	"os"
	"syscall"
	"time"
)

// Every is how often the program file is looked at.
const Every = 5 * time.Second

// Watch returns a channel that is closed once the file at exe is a different program from
// the one this process runs. The same new file must be seen on two checks in a row, so a
// copy that is still being written isn't taken. It stops looking when ctx ends.
func Watch(ctx context.Context, exe string, every time.Duration) <-chan struct{} {
	return watch(ctx, exe, every, func() (os.FileInfo, error) { return os.Stat("/proc/self/exe") })
}

// watch is Watch with the running program's file given (for tests).
func watch(ctx context.Context, exe string, every time.Duration, running func() (os.FileInfo, error)) <-chan struct{} {
	replaced := make(chan struct{})
	self, err := running()
	if err != nil {
		return replaced // can't tell: never reports
	}
	go func() {
		tick := time.NewTicker(every)
		defer tick.Stop()
		var seen os.FileInfo // a new file, seen once
		for {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
			}
			fi, err := os.Stat(exe)
			if err != nil || os.SameFile(fi, self) || !runnable(fi) {
				seen = nil // missing (uninstalled, or mid-upgrade), or still the same program
				continue
			}
			if seen != nil && os.SameFile(fi, seen) && fi.Size() == seen.Size() && fi.ModTime().Equal(seen.ModTime()) {
				close(replaced)
				return
			}
			seen = fi
		}
	}()
	return replaced
}

func runnable(fi os.FileInfo) bool {
	return fi.Mode().IsRegular() && fi.Mode().Perm()&0o111 != 0
}

// Restart replaces this process with the program at exe, with the same arguments and
// environment (the same process id: systemd sees nothing). It only returns on failure.
func Restart(exe string) error {
	return syscall.Exec(exe, os.Args, os.Environ())
}
