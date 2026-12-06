package workspace

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
)

// maxCopyNumber bounds the search for a free "_copyN" name.
const maxCopyNumber = 1000

// copyName is the name of the n-th copy: "bfs.cpp" → "bfs_copy.cpp", "bfs_copy2.cpp", …;
// folders and names without an extension (or dotfiles like ".env") get the suffix at the end.
func copyName(name string, dir bool, n int) string {
	suffix := "_copy"
	if n > 1 {
		suffix += strconv.Itoa(n)
	}
	ext := ""
	if !dir {
		if i := strings.LastIndexByte(name, '.'); i > 0 {
			ext = name[i:]
		}
	}
	return strings.TrimSuffix(name, ext) + suffix + ext
}

// Duplicate copies a file or folder next to itself under the first free "_copy" name and
// returns the copy's workspace-relative path. Files inside a copied folder keep their names.
// Symlinks are copied as links; nothing existing is ever overwritten.
func (f Files) Duplicate(rel string) (string, error) {
	srcAbs, err := f.resolveEntry(rel)
	if err != nil {
		return "", err
	}
	info, err := os.Lstat(srcAbs)
	if err != nil {
		return "", mapFSError(err, rel)
	}
	parentRel := path.Dir(filepath.ToSlash(rel))
	name := filepath.Base(srcAbs)
	for n := 1; n <= maxCopyNumber; n++ {
		dstRel := path.Join(parentRel, copyName(name, info.IsDir(), n))
		dstAbs := filepath.Join(filepath.Dir(srcAbs), copyName(name, info.IsDir(), n))
		if _, err := os.Lstat(dstAbs); err == nil {
			continue // taken: try the next number
		}
		if err := copyTree(srcAbs, dstAbs, info, true); err != nil {
			if errors.Is(err, errNameTaken) {
				continue // made by someone else meanwhile: theirs, so left alone
			}
			_ = os.RemoveAll(dstAbs) // no half-made copies
			return "", mapFSError(err, rel)
		}
		return dstRel, nil
	}
	return "", fmt.Errorf("%s: %w (too many copies)", rel, ErrExists)
}

// errNameTaken: the copy's name was taken (by someone else) before it could be created.
var errNameTaken = errors.New("name taken")

// copyTree copies src (described by info) to dst, which must not exist. For the top
// entry, a dst made meanwhile by someone else is errNameTaken (and nothing was created).
func copyTree(src, dst string, info fs.FileInfo, top bool) (err error) {
	defer func() {
		if top && errors.Is(err, fs.ErrExist) {
			err = errNameTaken
		}
	}()
	switch {
	case info.Mode()&fs.ModeSymlink != 0:
		target, err := os.Readlink(src)
		if err != nil {
			return err
		}
		return os.Symlink(target, dst)
	case info.IsDir():
		if err := os.Mkdir(dst, info.Mode().Perm()|0o700); err != nil {
			return err
		}
		top = false // dst is ours from here on
		entries, err := os.ReadDir(src)
		if err != nil {
			return err
		}
		for _, e := range entries {
			ei, err := e.Info()
			if err != nil {
				return err
			}
			if err := copyTree(filepath.Join(src, e.Name()), filepath.Join(dst, e.Name()), ei, false); err != nil {
				return err
			}
		}
		return nil
	case info.Mode().IsRegular():
		return copyRegular(src, dst, info.Mode().Perm())
	default:
		return nil // sockets, devices, pipes: not copied
	}
}

func copyRegular(src, dst string, perm fs.FileMode) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, perm|0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}
