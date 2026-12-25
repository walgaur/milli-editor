//go:build !linux

package update

import "os"

// runningProgram is the file this process runs, as found at its path when asked (Watch
// asks once, at the start): Linux's /proc/self/exe isn't there (running_linux.go).
func runningProgram() (os.FileInfo, error) {
	exe, err := os.Executable()
	if err != nil {
		return nil, err
	}
	return os.Stat(exe)
}
