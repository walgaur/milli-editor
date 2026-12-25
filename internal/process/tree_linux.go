package process

import "syscall"

// sysProcAttr is how every run's top process starts: in a process group of its own (so
// the whole group can be signalled), and killed if Milli dies, so no program outlives it.
func sysProcAttr() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{Setpgid: true, Pdeathsig: syscall.SIGKILL}
}
