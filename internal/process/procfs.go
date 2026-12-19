package process

import (
	"bytes"
	"os"
	"strconv"
	"strings"
	"time"
)

// Reading /proc: which processes belong to a run, and what they use.

var pageSize = int64(os.Getpagesize())

// clockTicks is USER_HZ, the unit of utime and stime in /proc/<pid>/stat (100 on every
// Linux architecture's user-space ABI).
const clockTicks = 100

// descendants returns pid and every process below it (children, their children, ...),
// read from /proc/<pid>/task/<tid>/children. ok is false when the kernel doesn't offer
// that file (it then can't be done without scanning all of /proc).
func descendants(pid int) (pids []int, ok bool) {
	queue := []int{pid}
	seen := map[int]bool{}
	for len(queue) > 0 {
		p := queue[0]
		queue = queue[1:]
		if seen[p] {
			continue
		}
		seen[p] = true
		pids = append(pids, p)
		dir := "/proc/" + strconv.Itoa(p) + "/task"
		tasks, err := os.ReadDir(dir)
		if err != nil {
			continue // exited meanwhile
		}
		for _, task := range tasks {
			data, err := os.ReadFile(dir + "/" + task.Name() + "/children")
			if err != nil {
				if os.IsNotExist(err) && p == pid {
					return nil, false
				}
				continue
			}
			for f := range strings.FieldsSeq(string(data)) {
				if child, err := strconv.Atoi(f); err == nil {
					queue = append(queue, child)
				}
			}
		}
	}
	return pids, true
}

// groupMembers returns every process whose process group is pgid, by scanning /proc.
func groupMembers(pgid int) []int {
	dir, err := os.Open("/proc")
	if err != nil {
		return nil
	}
	defer dir.Close()
	names, _ := dir.Readdirnames(-1)
	var pids []int
	for _, name := range names {
		if name[0] < '0' || name[0] > '9' {
			continue
		}
		data, err := os.ReadFile("/proc/" + name + "/stat")
		if err != nil {
			continue
		}
		if st, ok := parseStat(data); ok && st.Pgrp == pgid {
			if pid, err := strconv.Atoi(name); err == nil {
				pids = append(pids, pid)
			}
		}
	}
	return pids
}

// residentBytes is the resident memory of the given processes, from /proc/<pid>/statm
// (cheaper for the kernel to produce than stat).
func residentBytes(pids []int) int64 {
	var total int64
	for _, pid := range pids {
		data, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/statm")
		if err != nil {
			continue
		}
		f := strings.Fields(string(data))
		if len(f) < 2 {
			continue
		}
		if pages, err := strconv.ParseInt(f[1], 10, 64); err == nil {
			total += pages * pageSize
		}
	}
	return total
}

// usageOf is the resident memory and CPU time of the given processes.
func usageOf(pids []int) Usage {
	var u Usage
	var ticks int64
	for _, pid := range pids {
		if st, ok := ReadStat(pid); ok {
			u.MemoryBytes += st.RSSPages * pageSize
			ticks += st.CPUTicks
		}
	}
	u.CPUTime = time.Duration(ticks) * time.Second / clockTicks
	return u
}

// Stat is what Milli reads from /proc/<pid>/stat.
type Stat struct {
	PPID     int   // field 4
	Pgrp     int   // field 5
	Session  int   // field 6
	CPUTicks int64 // utime + stime (fields 14, 15), in clockTicks
	RSSPages int64 // field 24
}

// ReadStat reads a process's /proc/<pid>/stat; false if it's gone or unreadable.
func ReadStat(pid int) (Stat, bool) {
	data, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
	if err != nil {
		return Stat{}, false
	}
	return parseStat(data)
}

// parseStat reads /proc/<pid>/stat's content. The command name (field 2) may contain
// spaces and parentheses, so parsing starts after the last ')'.
func parseStat(data []byte) (Stat, bool) {
	i := bytes.LastIndexByte(data, ')')
	if i < 0 {
		return Stat{}, false
	}
	fields := bytes.Fields(data[i+1:])
	// fields[0] is field 3 (state), so field N is fields[N-3].
	if len(fields) < 22 {
		return Stat{}, false
	}
	ok := true
	num := func(n int) int64 {
		v, err := strconv.ParseInt(string(fields[n-3]), 10, 64)
		ok = ok && err == nil
		return v
	}
	st := Stat{
		PPID:     int(num(4)),
		Pgrp:     int(num(5)),
		Session:  int(num(6)),
		CPUTicks: num(14) + num(15),
		RSSPages: num(24),
	}
	return st, ok
}
