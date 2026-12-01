package process

import (
	"bufio"
	"bytes"
	"fmt"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

// macOS has no /proc and does not reliably enforce memory rlimits, so we sample ps.
const memoryPollInterval = 100 * time.Millisecond

// groupUsage sums resident memory and CPU time of every process in pgid.
func groupUsage(pgid int) (Usage, error) {
	out, err := exec.Command("ps", "-A", "-o", "pgid=,rss=,time=").Output()
	if err != nil {
		return Usage{}, fmt.Errorf("run ps: %w", err)
	}
	var u Usage
	sc := bufio.NewScanner(bytes.NewReader(out))
	for sc.Scan() {
		fields := bytes.Fields(sc.Bytes())
		if len(fields) != 3 {
			continue
		}
		pg, err1 := strconv.Atoi(string(fields[0]))
		kb, err2 := strconv.ParseInt(string(fields[1]), 10, 64)
		if err1 == nil && err2 == nil && pg == pgid {
			u.MemoryBytes += kb * 1024
			u.CPUTime += parseCPUTime(string(fields[2]))
		}
	}
	return u, nil
}

// parseCPUTime parses ps's TIME column: [[dd-]hh:]mm:ss.cc
func parseCPUTime(s string) time.Duration {
	var days int64
	if d, rest, ok := strings.Cut(s, "-"); ok {
		days, _ = strconv.ParseInt(d, 10, 64)
		s = rest
	}
	var total float64
	for _, part := range strings.Split(s, ":") {
		v, err := strconv.ParseFloat(part, 64)
		if err != nil {
			return 0
		}
		total = total*60 + v
	}
	return time.Duration((total + float64(days)*86400) * float64(time.Second))
}
