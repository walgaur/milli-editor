//go:build !linux

package process

import (
	"os"
	"runtime"
	"syscall"
)

// maxrssUnit: wait4's ru_maxrss is in kilobytes on the BSDs, bytes on macOS.
var maxrssUnit int64 = 1024

func init() {
	if runtime.GOOS == "darwin" {
		maxrssUnit = 1
	}
}

// OwnProgram is this process's own program.
func OwnProgram() (string, error) { return os.Executable() }

func helperAttr() *syscall.SysProcAttr { return &syscall.SysProcAttr{} }

// Adopting the program's orphans needs Linux's prctl.
func adoptOrphans() {}

func endOrphans() {}

// shrink and ownPeak read and reset the helper's memory through Linux's /proc
// (measure_linux.go); elsewhere the peak keeps the helper's own memory in it.
func shrink() {}

func ownPeak() int64 { return 0 }
