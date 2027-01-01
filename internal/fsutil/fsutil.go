// Package fsutil holds small file helpers shared by the packages that write the user's
// files and Milli's own (settings, state, test cases): crash-safe writes and copies, and
// the check for binary content.
package fsutil

import (
	"bytes"
	"cmp"
	"errors"
	"io"
	"io/fs"
	"math/rand/v2"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode/utf8"
)

// TempPrefix starts the name of every temporary file WriteFile creates next to its
// target. The file watcher and the file tree skip such names.
const TempPrefix = ".milli-tmp-"

// IsTemp reports whether name (a base name) is one of WriteFile's temporary files.
func IsTemp(name string) bool {
	return strings.HasPrefix(name, TempPrefix)
}

// WriteFile replaces path with data so that a crash or a full disk never leaves it
// half-written: the data goes to a temporary file in the same folder, is flushed to
// disk, and is then renamed over path. The file gets perm (not reduced by the umask).
//
// A rename gives path a new inode, so hard links to the old file keep the old content;
// callers that must keep hard links write in place instead.
func WriteFile(path string, data []byte, perm fs.FileMode) error {
	return write(path, perm, func(w io.Writer) error {
		_, err := w.Write(data)
		return err
	})
}

// WriteThrough is WriteFile that keeps path when it's a symlink (into a dotfiles folder,
// say): the file it leads to is replaced.
func WriteThrough(path string, data []byte, perm fs.FileMode) error {
	if real, err := filepath.EvalSymlinks(path); err == nil {
		path = real
	}
	return WriteFile(path, data, perm)
}

// CopyFile copies src to dst the same crash-safe way as WriteFile.
func CopyFile(src, dst string, perm fs.FileMode) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	return write(dst, perm, func(w io.Writer) error {
		_, err := io.Copy(w, in)
		return err
	})
}

// CopyNew copies src to dst, a new file: if dst exists (made meanwhile by someone else,
// say) it fails with fs.ErrExist and leaves it alone. A failed copy removes what it wrote.
func CopyNew(src, dst string, perm fs.FileMode) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, perm)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		os.Remove(dst)
	}
	return err
}

func write(path string, perm fs.FileMode, fill func(io.Writer) error) (err error) {
	dir, base := filepath.Split(path)
	if dir == "" {
		dir = "."
	}
	tmp, err := os.CreateTemp(dir, TempPrefix+base+"-*")
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			tmp.Close()
			os.Remove(tmp.Name())
		}
	}()
	if err = fill(tmp); err != nil {
		return err
	}
	if err = tmp.Chmod(perm); err != nil {
		return err
	}
	if err = tmp.Sync(); err != nil {
		return err
	}
	if err = tmp.Close(); err != nil {
		return err
	}
	if err = os.Rename(tmp.Name(), path); err != nil {
		return err
	}
	syncDir(dir)
	return nil
}

// WriteFileIn is WriteFile for a file of root, name relative to it: every step (the
// temporary file, the rename) stays inside root, symlinks included (os.Root).
func WriteFileIn(root *os.Root, name string, data []byte, perm fs.FileMode) (err error) {
	dir, base := filepath.Split(name)
	var tmp *os.File
	var tmpName string
	for range 100 {
		tmpName = filepath.Join(dir, TempPrefix+base+"-"+strconv.FormatUint(rand.Uint64(), 36))
		tmp, err = root.OpenFile(tmpName, os.O_WRONLY|os.O_CREATE|os.O_EXCL, perm)
		if !errors.Is(err, fs.ErrExist) {
			break
		}
	}
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			tmp.Close()
			_ = root.Remove(tmpName)
		}
	}()
	if _, err = tmp.Write(data); err != nil {
		return err
	}
	if err = tmp.Chmod(perm); err != nil {
		return err
	}
	if err = tmp.Sync(); err != nil {
		return err
	}
	if err = tmp.Close(); err != nil {
		return err
	}
	if err = root.Rename(tmpName, name); err != nil {
		return err
	}
	if d, err := root.Open(cmp.Or(dir, ".")); err == nil {
		_ = d.Sync()
		d.Close()
	}
	return nil
}

// syncDir flushes a folder's entries (the rename) to disk. It is best effort: some file
// systems don't support it, and the data itself is already safe.
func syncDir(dir string) {
	if d, err := os.Open(dir); err == nil {
		_ = d.Sync()
		d.Close()
	}
}

// LooksBinary reports whether data is not text an editor can safely change: it has NUL
// bytes (in the first 8000) or isn't valid UTF-8.
func LooksBinary(data []byte) bool {
	head := data[:min(len(data), 8000)]
	return bytes.IndexByte(head, 0) >= 0 || !utf8.Valid(data)
}
