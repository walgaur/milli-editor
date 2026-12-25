package terminal

import (
	"os"
	"strconv"
	"strings"
	"syscall"
)

// killSession kills every process still in the terminal's session (the shell's jobs,
// including ones that ignored the hang-up).
func (s *Session) killSession() {
	sid := s.cmd.Process.Pid
	entries, _ := os.ReadDir("/proc")
	for _, e := range entries {
		pid, err := strconv.Atoi(e.Name())
		if err != nil {
			continue
		}
		if sessionOf(pid) == sid {
			_ = syscall.Kill(pid, syscall.SIGKILL)
		}
	}
}

// lookInfo reads the foreground program's name and the shell's folder from /proc.
func (s *Session) lookInfo() (title, cwd string) {
	pid := s.cmd.Process.Pid
	title = s.shell
	if pgrp, err := foreground(s.pty); err == nil && pgrp > 0 && pgrp != pid {
		if comm, err := os.ReadFile("/proc/" + strconv.Itoa(pgrp) + "/comm"); err == nil {
			if name := strings.TrimSpace(string(comm)); name != "" {
				title = name
			}
		}
	}
	cwd, _ = os.Readlink("/proc/" + strconv.Itoa(pid) + "/cwd")
	return title, cwd
}
