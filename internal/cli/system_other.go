//go:build !linux

package cli

import "runtime"

// osName and kernel are read on Linux (system_linux.go); elsewhere, only the OS is known.
func osName() string { return runtime.GOOS }

func kernel() string { return "?" }
