//go:build !linux

package process

// A process tree's members and memory are read from Linux's /proc (procfs_linux.go).
// Elsewhere nothing is known: a run can't be measured or limited by polling, only stopped.

func descendants(int) ([]int, bool) { return nil, false }

func groupMembers(int) []int { return nil }

func residentBytes([]int) int64 { return 0 }

func sharedOutBytes([]int) int64 { return 0 }

func usageOf([]int) Usage { return Usage{} }

// ReadStat knows nothing of a process off Linux.
func ReadStat(int) (Stat, bool) { return Stat{}, false }
