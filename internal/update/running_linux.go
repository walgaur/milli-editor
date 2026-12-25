package update

import "os"

// runningProgram is the file this process runs: Linux keeps it as /proc/self/exe, even
// once the path has a new file (an upgrade).
func runningProgram() (os.FileInfo, error) { return os.Stat("/proc/self/exe") }
