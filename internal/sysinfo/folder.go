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
	// folderCostShare: a measurement isn't repeated sooner than this many times what it took
	// (one that took 2 s waits at least 40 s), so it never takes over 5% of a core.
	folderCostShare = 20
	// partialRefresh: a folder too big to measure within the budget is measured again only
	// this often (or when another folder is opened): the answer would be "at least" again.
	partialRefresh = 10 * time.Minute
)

// measureDue says whether the open folder is measured again: last is the last measurement,
// took how long it took, age how long ago it finished, dirty whether files changed since.
func measureDue(last api.FolderStats, took, age time.Duration, dirty bool) bool {
	if age < took*folderCostShare {
		return false
	}
	if last.Partial {
		return age >= partialRefresh
	}
	return dirty && age >= folderInterval || age >= folderRefresh
}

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
