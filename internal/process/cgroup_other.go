//go:build !linux

package process

import "errors"

// cgroups (v2, through systemd) are Linux's (cgroup_linux.go): elsewhere runs use process
// groups only.
type cgroupRoot struct{ dir string }

func setupCgroups() (*cgroupRoot, error) { return nil, errors.New("cgroups are only on Linux") }

func (c *cgroupRoot) newTree(int64) (tree, error) {
	return nil, errors.New("cgroups are only on Linux")
}
