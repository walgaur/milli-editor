//go:build unix && !linux && !darwin

package process

import "time"

const memoryPollInterval = time.Second

// groupRSS is not implemented on other Unix systems; the memory limit is not enforced.
// TODO(spec): add a /proc or sysctl based implementation if BSDs become a target.
func groupRSS(int) (int64, error) { return 0, errUnsupported }
