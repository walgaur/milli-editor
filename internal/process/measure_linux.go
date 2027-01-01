package process

import (
	"os"
	"strconv"
	"strings"
	"syscall"
)

// maxrssUnit: wait4's ru_maxrss is in kilobytes on Linux.
const maxrssUnit = 1024

// ownProgram is this process's own program: the one that's running even after an upgrade put
// another file in its place, whose helper may take other arguments.
func ownProgram() (string, error) { return "/proc/self/exe", nil }

// helperAttr: the helper is killed when Milli dies (so is the program, through it).
func helperAttr() *syscall.SysProcAttr { return &syscall.SysProcAttr{Pdeathsig: syscall.SIGKILL} }

// shrink lowers the helper's own peak memory before it starts the program, which shares
// the helper's memory until it execs (and the kernel counts that towards the program's
// peak). Most of it is pages of milli's binary: read-only file pages, which the kernel
// reads back from the file when they're used again. Dropping them and resetting the
// helper's high-water mark ("5" to clear_refs) leaves only what the helper really uses.
// A mapping with changed (anonymous) pages is kept: those can't be read back.
func shrink() {
	smaps, err := os.ReadFile("/proc/self/smaps")
	if err != nil {
		return
	}
	var start, end uint64
	droppable := false
	for line := range strings.Lines(string(smaps)) {
		f := strings.Fields(line)
		if len(f) == 0 {
			continue
		}
		if lo, hi, ok := strings.Cut(f[0], "-"); ok && len(f) >= 5 {
			// A mapping: start-end perms offset dev inode [path].
			var err1, err2 error
			start, err1 = strconv.ParseUint(lo, 16, 64)
			end, err2 = strconv.ParseUint(hi, 16, 64)
			droppable = err1 == nil && err2 == nil && len(f) >= 6 && f[1][1] != 'w' && f[4] != "0" && strings.HasPrefix(f[5], "/")
			continue
		}
		if f[0] == "Anonymous:" && droppable {
			if len(f) >= 2 && f[1] == "0" {
				_, _, _ = syscall.Syscall(syscall.SYS_MADVISE, uintptr(start), uintptr(end-start), syscall.MADV_DONTNEED)
			}
			droppable = false
		}
	}
	_ = os.WriteFile("/proc/self/clear_refs", []byte("5"), 0)
}

// ownPeak returns the helper's own peak memory (VmHWM), or 0.
func ownPeak() int64 {
	status, err := os.ReadFile("/proc/self/status")
	if err != nil {
		return 0
	}
	for line := range strings.Lines(string(status)) {
		if rest, ok := strings.CutPrefix(line, "VmHWM:"); ok {
			f := strings.Fields(rest)
			if kb, err := strconv.ParseInt(f[0], 10, 64); err == nil && len(f) == 2 && f[1] == "kB" {
				return kb * 1024
			}
		}
	}
	return 0
}
