//go:build !linux

package process

import "syscall"

// sysProcAttr is how every run's top process starts: in a process group of its own, so the
// whole group can be signalled. (Killing it when Milli dies is Linux's Pdeathsig.)
func sysProcAttr() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{Setpgid: true}
}
