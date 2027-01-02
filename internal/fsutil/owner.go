package fsutil

import (
	"io/fs"
	"os"
	"syscall"
)

// Private reports whether dir is a real folder (not a link to one), owned by this user, that
// nobody else can read or write. In /tmp, any other one may have been put there by another
// user, for Milli to use.
func Private(dir string) bool {
	info, err := os.Lstat(dir)
	return err == nil && info.IsDir() && info.Mode().Perm()&0o077 == 0 && Mine(info)
}

// Mine reports whether this user owns a file.
func Mine(info fs.FileInfo) bool {
	st, ok := info.Sys().(*syscall.Stat_t)
	return ok && int(st.Uid) == os.Getuid()
}
