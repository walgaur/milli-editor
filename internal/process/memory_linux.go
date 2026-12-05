package process

import (
	"bytes"
	"fmt"
	"os"
	"strconv"
	"time"
)

const memoryPollInterval = 50 * time.Millisecond

var pageSize = int64(os.Getpagesize())

// clockTicks is USER_HZ, the unit of utime/stime in /proc/<pid>/stat (100 on every
// Linux architecture's user-space ABI).
const clockTicks = 100

// groupUsage sums resident memory and CPU time of every process whose process group is
// pgid, except the process skip (0: none), read from /proc/<pid>/stat.
func groupUsage(pgid, skip int) (Usage, error) {
	dir, err := os.Open("/proc")
	if err != nil {
		return Usage{}, fmt.Errorf("open /proc: %w", err)
	}
	defer dir.Close()
	names, err := dir.Readdirnames(-1)
	if err != nil {
		return Usage{}, fmt.Errorf("list /proc: %w", err)
	}
	var u Usage
	var ticks int64
	skipName := strconv.Itoa(skip)
	for _, name := range names {
		if name[0] < '0' || name[0] > '9' || name == skipName {
			continue
		}
		data, err := os.ReadFile("/proc/" + name + "/stat")
		if err != nil {
			continue // process exited meanwhile
		}
		st, ok := parseStat(data)
		if ok && st.pgrp == pgid {
			u.MemoryBytes += st.rssPages * pageSize
			ticks += st.cpuTicks
		}
	}
	u.CPUTime = time.Duration(ticks) * time.Second / clockTicks
	return u, nil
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
