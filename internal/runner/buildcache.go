package runner

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

// The build cache keeps the last builds of compiled programs, so running again code that
// didn't change (▶ on one test case, Run after editing only the input) starts at once
// instead of compiling it again. A build is found by a hash of everything that makes it:
// the language, the compiler (its path, size and date: an upgraded compiler builds anew),
// the flags, the file's name and text, and the helper. It holds what the build made (a
// program, or a folder such as Java's classes) and what the compiler printed (its warnings
// show again). Any trouble with the cache just means a normal compile.
//
// Files of the user's that the compiler reads from elsewhere (a header through -I or an
// absolute path, a library through -L) are not part of the hash: after changing one, the
// person picks "Compile and run" (Request.Rebuild).

// buildsKept is how many builds the cache keeps (the least recently used go first).
const buildsKept = 30

// buildMax is the largest build kept: a program with a huge initialised array is as big as
// the array, and every edit would keep another copy. It's compiled again each time instead.
const buildMax = 32 << 20

// compileLogMax is how much of a compiler's output is kept with a build.
const compileLogMax = 256 << 10

type buildCache struct {
	dir string // "" = no cache
	mu  sync.Mutex
}

// key names the build that steps make ("" when it can't be cached: no cache, or a compiler
// not found).
func (c *buildCache) key(x execution, steps [][]string) string {
	if c == nil || c.dir == "" {
		return ""
	}
	h := sha256.New()
	part := func(s string) { fmt.Fprintf(h, "%d:%s\n", len(s), s) }
	part(x.def.ID)
	for i, args := range steps {
		tool, err := exec.LookPath(args[0])
		if err != nil {
			return ""
		}
		info, err := os.Stat(tool)
		if err != nil {
			return ""
		}
		part(fmt.Sprintf("%s %d %d", tool, info.Size(), info.ModTime().UnixNano()))
		part(strings.Join(x.plan.Build[i], "\x00")) // not args: they have this run's folder
	}
	part(strings.Join(x.tool, "\x00"))
	part(strings.Join(x.flags, "\x00"))
	part(x.plan.FileName)
	part(x.req.FileName) // the compiler's messages, kept too, name it
	part(x.req.Content)
	if x.def.Helper != nil {
		part(x.def.Helper.Name)
		part(x.def.Helper.For(x.req.Interactive))
	}
	return hex.EncodeToString(h.Sum(nil)[:16])
}

// get copies a kept build to out (a program or a folder), and returns what its compiler
// printed. One that can't be used (a file in it is empty: a power cut came before it reached
// the disk) is dropped, so the new build can take its place.
func (c *buildCache) get(key, out string) (log []byte, ok bool) {
	dir := filepath.Join(c.dir, key)
	kept := filepath.Join(dir, "program")
	if hasEmptyFile(kept) || copyTree(kept, out) != nil {
		_ = os.RemoveAll(out) // half a folder
		c.drop(key)
		return nil, false
	}
	log, _ = os.ReadFile(filepath.Join(dir, "compile.log"))
	now := time.Now()
	_ = os.Chtimes(dir, now, now) // used: kept longer
	return log, true
}

// drop forgets a kept build.
func (c *buildCache) drop(key string) {
	_ = os.RemoveAll(filepath.Join(c.dir, key))
}

// put keeps the build at out (unless it's over buildMax), with what its compiler printed.
func (c *buildCache) put(key, out string, log []byte) {
	if treeSize(out) > buildMax {
		return
	}
	if err := os.MkdirAll(c.dir, 0o700); err != nil {
		return
	}
	tmp, err := os.MkdirTemp(c.dir, ".new-")
	if err != nil {
		return
	}
	if copyTree(out, filepath.Join(tmp, "program")) != nil ||
		os.WriteFile(filepath.Join(tmp, "compile.log"), log, 0o600) != nil ||
		os.Rename(tmp, filepath.Join(c.dir, key)) != nil { // there already (two runs at once): fine
		_ = os.RemoveAll(tmp)
		return
	}
	c.prune()
}

// prune removes the least recently used builds past buildsKept, ones over buildMax (kept by
// an earlier Milli), and new ones left unfinished (a crash) for over an hour.
func (c *buildCache) prune() {
	c.mu.Lock()
	defer c.mu.Unlock()
	entries, err := os.ReadDir(c.dir)
	if err != nil {
		return
	}
	type build struct {
		name string
		used time.Time
	}
	var builds []build
	for _, e := range entries {
		info, err := e.Info()
		if err != nil || !e.IsDir() {
			continue
		}
		if strings.HasPrefix(e.Name(), ".new-") {
			if time.Since(info.ModTime()) > time.Hour {
				_ = os.RemoveAll(filepath.Join(c.dir, e.Name()))
			}
			continue
		}
		if treeSize(filepath.Join(c.dir, e.Name(), "program")) > buildMax {
			_ = os.RemoveAll(filepath.Join(c.dir, e.Name()))
			continue
		}
		builds = append(builds, build{e.Name(), info.ModTime()})
	}
	slices.SortFunc(builds, func(a, b build) int { return b.used.Compare(a.used) })
	for _, b := range builds[min(len(builds), buildsKept):] {
		_ = os.RemoveAll(filepath.Join(c.dir, b.name))
	}
}

// treeSize is how many bytes a file, or the files in a folder, have.
func treeSize(path string) int64 {
	var size int64
	_ = filepath.WalkDir(path, func(_ string, e fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if info, err := e.Info(); err == nil && info.Mode().IsRegular() {
			size += info.Size()
		}
		return nil
	})
	return size
}

// hasEmptyFile reports whether a file, or one in a folder, has nothing in it.
func hasEmptyFile(path string) bool {
	empty := false
	_ = filepath.WalkDir(path, func(_ string, e fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if info, err := e.Info(); err == nil && info.Mode().IsRegular() && info.Size() == 0 {
			empty = true
			return fs.SkipAll
		}
		return nil
	})
	return empty
}

// copyTree copies a file or a folder of files, closed to other users.
func copyTree(from, to string) error {
	return filepath.WalkDir(from, func(path string, e fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(from, path)
		if err != nil {
			return err
		}
		target := filepath.Join(to, rel)
		if e.IsDir() {
			return os.Mkdir(target, 0o700)
		}
		if !e.Type().IsRegular() {
			return fmt.Errorf("%s isn't a file or a folder", path)
		}
		return copyFile(path, target, 0o700)
	})
}

func copyFile(from, to string, mode os.FileMode) error {
	src, err := os.Open(from)
	if err != nil {
		return err
	}
	defer src.Close()
	dst, err := os.OpenFile(to, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, mode)
	if err != nil {
		return err
	}
	if _, err := io.Copy(dst, src); err != nil {
		dst.Close()
		return err
	}
	return dst.Close()
}

// logCapture keeps the start of what a compiler prints (up to compileLogMax). Its two output
// streams write at the same time.
type logCapture struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (l *logCapture) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if room := compileLogMax - l.buf.Len(); room > 0 {
		l.buf.Write(p[:min(len(p), room)])
	}
	return len(p), nil
}
