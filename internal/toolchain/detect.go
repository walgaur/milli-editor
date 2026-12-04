// Package toolchain finds the compilers and interpreters on this machine: the usual program
// for each language, or the one the user set in Settings → Languages. Milli doesn't install
// them; when one is missing it says which program it looked for.
package toolchain

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"milli/internal/language"
)

const versionTimeout = 5 * time.Second

// Status is the detection result for one language.
type Status struct {
	Available bool
	Command   []string // the candidate that worked, e.g. ["python3"]
	Version   string   // first line of the version output
	// Program is what was used or looked for: the custom path when one is set, otherwise
	// the program found, or the usual one ("g++") when none was.
	Program string
	Custom  bool // Program came from the user's setting
}

// Detector finds toolchains and caches results for a short time, so newly installed
// toolchains show up without restarting milli.
type Detector struct {
	ttl time.Duration
	now func() time.Time

	mu    sync.Mutex
	cache map[string]cachedStatus
}

type cachedStatus struct {
	status Status
	at     time.Time
}

// NewDetector returns a Detector whose results are reused for ttl.
func NewDetector(ttl time.Duration) *Detector {
	return &Detector{ttl: ttl, now: time.Now, cache: map[string]cachedStatus{}}
}

// Detect returns the toolchain status for a language. path is the user's setting for it
// ("" = find the usual program).
func (d *Detector) Detect(ctx context.Context, def language.Definition, path string) Status {
	key := def.ID + "\x00" + path
	d.mu.Lock()
	c, ok := d.cache[key]
	d.mu.Unlock()
	if ok && d.now().Sub(c.at) < d.ttl {
		return c.status
	}
	st := d.detect(ctx, def, path)
	if ctx.Err() == nil { // don't cache a result cut short by cancellation
		d.mu.Lock()
		d.cache[key] = cachedStatus{status: st, at: d.now()}
		d.mu.Unlock()
	}
	return st
}

// DetectAll detects every language concurrently, returning statuses keyed by language id.
// paths holds the user's settings by language id.
func (d *Detector) DetectAll(ctx context.Context, defs []language.Definition, paths map[string]string) map[string]Status {
	out := make(map[string]Status, len(defs))
	var mu sync.Mutex
	var wg sync.WaitGroup
	for _, def := range defs {
		wg.Go(func() {
			st := d.Detect(ctx, def, paths[def.ID])
			mu.Lock()
			out[def.ID] = st
			mu.Unlock()
		})
	}
	wg.Wait()
	return out
}

func (d *Detector) detect(ctx context.Context, def language.Definition, path string) Status {
	if path != "" {
		return detectPath(ctx, def, path)
	}
	for _, c := range def.Detect {
		if len(c.Command) == 0 {
			continue
		}
		if _, err := exec.LookPath(c.Command[0]); err != nil {
			continue
		}
		version, ok := runVersion(ctx, append(slices.Clone(c.Command), c.VersionArgs...))
		if !ok {
			continue
		}
		return Status{Available: true, Command: slices.Clone(c.Command), Version: version, Program: strings.Join(c.Command, " ")}
	}
	st := Status{}
	if len(def.Detect) > 0 && len(def.Detect[0].Command) > 0 {
		st.Program = def.Detect[0].Command[0]
	}
	return st
}

// detectPath checks the program the user set: it must exist, be executable and answer the
// language's version flag.
func detectPath(ctx context.Context, def language.Definition, path string) Status {
	st := Status{Program: path, Custom: true}
	program, err := ExpandPath(path)
	if err != nil {
		return st
	}
	if _, err := exec.LookPath(program); err != nil {
		return st
	}
	var versionArgs []string
	if len(def.Detect) > 0 {
		versionArgs = def.Detect[0].VersionArgs
	}
	version, ok := runVersion(ctx, append([]string{program}, versionArgs...))
	if !ok {
		return st
	}
	st.Available, st.Command, st.Version = true, []string{program}, version
	return st
}

// ExpandPath turns a setting into a program to run: "~/" becomes the home folder; a bare
// name is looked up on PATH when run.
func ExpandPath(path string) (string, error) {
	if rest, ok := strings.CutPrefix(path, "~/"); ok {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		return filepath.Join(home, rest), nil
	}
	return path, nil
}

// MissingMessage explains a missing toolchain and what to do about it.
func MissingMessage(def language.Definition, st Status) string {
	what := def.ToolNoun
	if what == "" {
		what = def.Name + " interpreter"
		if def.Compiled() {
			what = def.Name + " compiler"
		}
	}
	if st.Custom {
		return fmt.Sprintf("%s not found at %s (set in Settings → Languages): check the path, or clear it to use the usual one.", what, st.Program)
	}
	return fmt.Sprintf("%s not found (%s). Install it, or set its path in Settings → Languages.", what, st.Program)
}

func runVersion(ctx context.Context, args []string) (string, bool) {
	ctx, cancel := context.WithTimeout(ctx, versionTimeout)
	defer cancel()
	out, err := exec.CommandContext(ctx, args[0], args[1:]...).CombinedOutput()
	if err != nil {
		return "", false
	}
	for line := range strings.SplitSeq(string(out), "\n") {
		if line = strings.TrimSpace(line); line != "" {
			return line, true
		}
	}
	return "", true
}
