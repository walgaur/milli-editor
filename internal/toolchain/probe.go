package toolchain

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"milli/internal/language"
)

// check runs a candidate's version command and applies the language's requirements.
func (d *Detector) check(ctx context.Context, tc language.Toolchain, c candidate) (Version, string) {
	line, ok := d.versionLine(ctx, tc, c)
	if !ok {
		return Version{}, fmt.Sprintf("didn't answer %s", strings.Join(tc.VersionArgs, " "))
	}
	number, ver, ok := parseVersion(tc.VersionText(line))
	if !ok {
		return Version{}, fmt.Sprintf("no version number in %q", line)
	}
	if _, oldest, ok := parseVersion(tc.MinVersion); ok && compareVersions(ver, oldest) < 0 {
		return Version{}, fmt.Sprintf("version %s is too old (needs %s or newer)", number, tc.MinVersion)
	}
	for _, name := range tc.Needs {
		if !isProgram(filepath.Join(filepath.Dir(c.real), name)) {
			return Version{}, fmt.Sprintf("no %s next to it (a runtime alone can't run source files)", name)
		}
	}
	return Version{Path: c.path, Real: c.real, Family: c.family, Number: number, Line: line, Added: c.added, AddedAs: c.addedAs, version: ver}, ""
}

// versionLine is the first line of the program's version output, kept until the file changes.
func (d *Detector) versionLine(ctx context.Context, tc language.Toolchain, c candidate) (string, bool) {
	info, err := os.Stat(c.real)
	if err != nil {
		return "", false
	}
	d.mu.Lock()
	cv, ok := d.versions[c.real]
	d.mu.Unlock()
	if ok && cv.mod.Equal(info.ModTime()) && cv.size == info.Size() {
		return cv.line, cv.ok
	}
	// Run as found (clang++, not the clang it links to); the output is the same either way.
	line, ok, timedOut := runVersion(ctx, append([]string{c.path}, tc.VersionArgs...))
	if ctx.Err() == nil && !timedOut { // a slow first start (a cold JVM) is asked again next time
		d.mu.Lock()
		d.versions[c.real] = cachedVersion{mod: info.ModTime(), size: info.Size(), line: line, ok: ok}
		d.mu.Unlock()
	}
	return line, ok
}

// versionOutputMax bounds the version output read (only its first line is used).
const versionOutputMax = 64 << 10

// runVersion runs a version command and returns the first line of its output. timedOut
// says it didn't answer in time. The command runs in a process group of its own, which is
// killed at the deadline, so a wrapper script whose child keeps the output open can't make
// it wait forever. It runs in /, not where Milli was started: `go version` in a project whose
// go.mod asks for a newer Go tries to download that one first.
func runVersion(ctx context.Context, args []string) (line string, ok, timedOut bool) {
	ctx, cancel := context.WithTimeout(ctx, versionTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, args[0], args[1:]...)
	cmd.Dir = "/"
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
	cmd.WaitDelay = time.Second // then the output pipe is closed, whoever holds it
	out := &limitedBuffer{max: versionOutputMax}
	cmd.Stdout, cmd.Stderr = out, out
	err := cmd.Run()
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return "", false, true
	}
	if err != nil && !errors.Is(err, exec.ErrWaitDelay) { // ErrWaitDelay: it exited, a child kept the output open
		return "", false, false
	}
	for l := range strings.SplitSeq(out.String(), "\n") {
		if l = strings.TrimSpace(l); l != "" {
			return l, true, false
		}
	}
	return "", false, false
}

// limitedBuffer keeps the first max bytes written to it and drops the rest.
type limitedBuffer struct {
	bytes.Buffer
	max int
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	if room := b.max - b.Len(); room > 0 {
		b.Buffer.Write(p[:min(len(p), room)])
	}
	return len(p), nil
}
