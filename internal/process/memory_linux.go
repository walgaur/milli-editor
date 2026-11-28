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

// groupRSS returns the summed resident set size (bytes) of every process whose
// process group is pgid, read from /proc/<pid>/stat.
func groupRSS(pgid int) (int64, error) {
	dir, err := os.Open("/proc")
	if err != nil {
		return 0, fmt.Errorf("open /proc: %w", err)
	}
	defer dir.Close()
	names, err := dir.Readdirnames(-1)
	if err != nil {
		return 0, fmt.Errorf("list /proc: %w", err)
	}
	var total int64
	for _, name := range names {
		if name[0] < '0' || name[0] > '9' {
			continue
		}
		data, err := os.ReadFile("/proc/" + name + "/stat")
		if err != nil {
			continue // process exited meanwhile
		}
		pg, rssPages, ok := parseStat(data)
		if ok && pg == pgid {
			total += rssPages * pageSize
		}
	}
	return total, nil
}

// parseStat extracts pgrp (field 5) and rss (field 24) from /proc/<pid>/stat.
// The command name (field 2) may contain spaces and parentheses, so parsing starts
// after the last ')'.
func parseStat(data []byte) (pgrp int, rssPages int64, ok bool) {
	i := bytes.LastIndexByte(data, ')')
	if i < 0 {
		return 0, 0, false
	}
	fields := bytes.Fields(data[i+1:])
	// fields[0] is field 3 (state), so field N is fields[N-3].
	if len(fields) < 22 {
		return 0, 0, false
	}
	pg, err1 := strconv.Atoi(string(fields[2]))
	rss, err2 := strconv.ParseInt(string(fields[21]), 10, 64)
	if err1 != nil || err2 != nil {
		return 0, 0, false
	}
	return pg, rss, true
}
