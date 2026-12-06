package terminal

import (
	"crypto/rand"
	"encoding/hex"
	"os"
	"syscall"
	"unsafe"
)

func newID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// setSize and foreground use the descriptor without (*os.File).Fd, which would switch the
// pseudo-terminal to blocking reads that closing it no longer interrupts.
func setSize(f *os.File, cols, rows int) error {
	ws := struct{ rows, cols, x, y uint16 }{uint16(clamp(rows, 2, 1000)), uint16(clamp(cols, 2, 1000)), 0, 0}
	return ioctl(f, syscall.TIOCSWINSZ, unsafe.Pointer(&ws))
}

func foreground(f *os.File) (int, error) {
	var pgrp int32
	err := ioctl(f, syscall.TIOCGPGRP, unsafe.Pointer(&pgrp))
	return int(pgrp), err
}

func ioctl(f *os.File, req uintptr, arg unsafe.Pointer) error {
	sc, err := f.SyscallConn()
	if err != nil {
		return err
	}
	var errno syscall.Errno
	if err := sc.Control(func(fd uintptr) {
		_, _, errno = syscall.Syscall(syscall.SYS_IOCTL, fd, req, uintptr(arg))
	}); err != nil {
		return err
	}
	if errno != 0 {
		return errno
	}
	return nil
}

func clamp(v, lo, hi int) int { return min(max(v, lo), hi) }
