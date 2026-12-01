//go:build unix && !linux && !darwin

package process

import "time"

const memoryPollInterval = time.Second

// groupUsage is not implemented on other Unix systems; the memory limit is not enforced.
// TODO(spec): add a /proc or sysctl based implementation if BSDs become a target.
func groupUsage(int) (Usage, error) { return Usage{}, errUnsupported }
