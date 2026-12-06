package sysinfo

import (
	"errors"
	"io/fs"
	"path/filepath"
	"time"

	"milli/internal/api"
)

const (
	// folderInterval: the soonest the open folder is measured again after files changed.
	folderInterval = 10 * time.Second
	// folderRefresh: how often it is measured anyway.
	folderRefresh = time.Minute
	// folderBudget caps one measurement; a bigger folder is reported as "at least".
	folderBudget = 3 * time.Second
)

var errBudget = errors.New("time budget spent")

// folderSize adds up the sizes of the regular files under root (symlinks are not followed;
// unreadable entries are skipped). Partial is set when the time budget ran out.
func folderSize(root string, budget time.Duration) api.FolderStats {
	st := api.FolderStats{Path: root}
	deadline := time.Now().Add(budget)
	n := 0
	err := filepath.WalkDir(root, func(_ string, d fs.DirEntry, err error) error {
		if err != nil {
			if d != nil && d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if n++; n%256 == 0 && time.Now().After(deadline) {
			return errBudget
		}
		if !d.Type().IsRegular() {
			return nil
		}
		if info, err := d.Info(); err == nil {
			st.Bytes += uint64(info.Size())
			st.Files++
		}
		return nil
	})
	st.Partial = errors.Is(err, errBudget)
	return st
}
