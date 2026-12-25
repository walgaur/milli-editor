//go:build !linux

package sysinfo

import "errors"

// The machine's CPU, load and memory are read from Linux's /proc (proc_linux.go); elsewhere
// the status bar shows none.

var errNoProc = errors.New("system usage is only known on Linux")

type cpuTimes struct{ busy, total uint64 }

func readCPUTimes() (cpuTimes, error) { return cpuTimes{}, errNoProc }

func readLoad1() (float64, error) { return 0, errNoProc }

func readMemory() (total, available uint64, err error) { return 0, 0, errNoProc }
