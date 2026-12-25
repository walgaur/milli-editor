//go:build !linux

package terminal

import "syscall"

// killSession kills the shell's process group: finding every process of its session (its
// jobs too) needs Linux's /proc (session_linux.go).
func (s *Session) killSession() {
	_ = syscall.Kill(-s.cmd.Process.Pid, syscall.SIGKILL)
}

// lookInfo: what runs in the terminal and its folder are read from Linux's /proc
// (session_linux.go); elsewhere the title is the shell's name.
func (s *Session) lookInfo() (title, cwd string) {
	return s.shell, ""
}
