package process

import (
	"bufio"
	"bytes"
	"fmt"
	"os/exec"
	"strconv"
	"time"
)

// macOS has no /proc and does not reliably enforce memory rlimits, so we sample ps.
const memoryPollInterval = 100 * time.Millisecond

// groupRSS returns the summed resident set size (bytes) of every process in pgid.
func groupRSS(pgid int) (int64, error) {
	out, err := exec.Command("ps", "-A", "-o", "pgid=,rss=").Output()
	if err != nil {
		return 0, fmt.Errorf("run ps: %w", err)
	}
	var total int64
	sc := bufio.NewScanner(bytes.NewReader(out))
	for sc.Scan() {
		fields := bytes.Fields(sc.Bytes())
		if len(fields) != 2 {
			continue
		}
		pg, err1 := strconv.Atoi(string(fields[0]))
		kb, err2 := strconv.ParseInt(string(fields[1]), 10, 64)
		if err1 == nil && err2 == nil && pg == pgid {
			total += kb * 1024
		}
	}
	return total, nil
}
