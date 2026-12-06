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
		if st, ok := parseStat(data); ok && st.pgrp == pgid {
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
		data, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
		if err != nil {
			continue
		}
		if st, ok := parseStat(data); ok {
			u.MemoryBytes += st.rssPages * pageSize
			ticks += st.cpuTicks
		}
	}
	u.CPUTime = time.Duration(ticks) * time.Second / clockTicks
	return u
}

type procStat struct {
	pgrp     int
	rssPages int64
	cpuTicks int64 // utime + stime
}

// parseStat extracts pgrp (field 5), utime and stime (14, 15) and rss (24) from
// /proc/<pid>/stat. The command name (field 2) may contain spaces and parentheses, so
// parsing starts after the last ')'.
func parseStat(data []byte) (procStat, bool) {
	i := bytes.LastIndexByte(data, ')')
	if i < 0 {
		return procStat{}, false
	}
	fields := bytes.Fields(data[i+1:])
	// fields[0] is field 3 (state), so field N is fields[N-3].
	if len(fields) < 22 {
		return procStat{}, false
	}
	pg, err1 := strconv.Atoi(string(fields[2]))
	utime, err2 := strconv.ParseInt(string(fields[11]), 10, 64)
	stime, err3 := strconv.ParseInt(string(fields[12]), 10, 64)
	rss, err4 := strconv.ParseInt(string(fields[21]), 10, 64)
	if err1 != nil || err2 != nil || err3 != nil || err4 != nil {
		return procStat{}, false
	}
	return procStat{pgrp: pg, rssPages: rss, cpuTicks: utime + stime}, true
}
