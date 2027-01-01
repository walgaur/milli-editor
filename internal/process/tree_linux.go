package process

import "syscall"

// sysProcAttr is how every run's top process starts: in a process group of its own (so
// the whole group can be signalled), and killed if Milli dies. What it started itself may
// stay behind when Milli is killed; a normal end stops those too.
func sysProcAttr() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{Setpgid: true, Pdeathsig: syscall.SIGKILL}
}
