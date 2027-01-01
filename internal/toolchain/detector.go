package toolchain

import (
	"context"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"milli/internal/api"
	"milli/internal/language"
)

// Detector finds toolchains. A scan (reading PATH and the install folders) is reused for a
// short time, so newly installed toolchains show up without restarting milli; version output
// is kept per program file until the file changes, so rescans run nothing new.
type Detector struct {
	ttl time.Duration

	mu       sync.Mutex
	scans    map[string]cachedScan
	scanning map[string]*inflight     // scans in progress, shared by everyone asking meanwhile
	versions map[string]cachedVersion // by real path
	dirs     map[string]cachedDir     // folder listings, by folder
}

// inflight is a scan in progress; done closes when found is set.
type inflight struct {
	done  chan struct{}
	found Found
}

type cachedScan struct {
	found Found
	at    time.Time
}

type cachedVersion struct {
	mod  time.Time
	size int64
	line string
	ok   bool
}

// NewDetector returns a Detector whose scans are reused for ttl.
func NewDetector(ttl time.Duration) *Detector {
	return &Detector{
		ttl:      ttl,
		scans:    map[string]cachedScan{},
		scanning: map[string]*inflight{},
		versions: map[string]cachedVersion{},
		dirs:     map[string]cachedDir{},
	}
}

// Refresh forgets the scans, and the programs that didn't answer their version command,
// so the next look sees what was installed or fixed since.
func (d *Detector) Refresh() {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.scans = map[string]cachedScan{}
	for real, v := range d.versions {
		if !v.ok {
			delete(d.versions, real)
		}
	}
}

// Resolve returns what a run of the language uses: the pinned version if it's there, else
// the latest.
func (d *Detector) Resolve(ctx context.Context, def language.Definition, ls api.LanguageSettings) Status {
	found := d.Find(ctx, def, ls.Paths, ls.Skip)
	st := Status{Program: def.Toolchain.Usual, Found: found}
	v, ok := Version{}, false
	if ls.Program != "" {
		if v, ok = found.pinned(ls.Program); ok {
			st.Pinned = true
		} else {
			st.PinMissing = true
		}
	}
	if !ok {
		v, ok = found.latest()
	}
	if ok {
		st.Available, st.Command, st.Version, st.Program = true, []string{v.Path}, v.Line, v.Path
	}
	return st
}

// pinned finds the version a pin names: its path, or the same program reached another way
// (an older setting may name "python3.12" or "~/bin/python").
func (f Found) pinned(pin string) (Version, bool) {
	for _, v := range f.Versions {
		if v.Path == pin {
			return v, true
		}
	}
	program, err := lookProgram(pin)
	if err != nil {
		return Version{}, false
	}
	// A virtual environment that isn't listed counts as the Python it was made from.
	for _, same := range []func(string) (string, error){identity, filepath.EvalSymlinks} {
		real, err := same(program)
		if err != nil {
			return Version{}, false
		}
		for _, v := range f.Versions {
			if v.Real == real {
				return v, true
			}
		}
	}
	return Version{}, false
}

// Find lists a language's compilers or interpreters, with the user's added paths and
// without what's in the skipped folders.
//
// A scan is reused for the Detector's ttl, and a scan already running for the same
// language and settings is waited for rather than repeated.
func (d *Detector) Find(ctx context.Context, def language.Definition, added, skip []string) Found {
	key := def.ID + "\x00" + strings.Join(added, "\x00") + "\x01" + strings.Join(skip, "\x00")
	d.mu.Lock()
	if c, ok := d.scans[key]; ok && time.Since(c.at) < d.ttl {
		d.mu.Unlock()
		return c.found
	}
	if run, ok := d.scanning[key]; ok {
		d.mu.Unlock()
		select {
		case <-run.done:
			return run.found
		case <-ctx.Done():
			return Found{}
		}
	}
	run := &inflight{done: make(chan struct{})}
	d.scanning[key] = run
	d.mu.Unlock()

	// The scan isn't tied to the caller that started it: others may be waiting for it, and
	// cancelling it would cut every version check short, so all of them would hear "not
	// found". Each check has its own timeout. A cancelled caller just stops waiting.
	go func() {
		found := d.scan(context.WithoutCancel(ctx), def, added, skip)
		d.mu.Lock()
		delete(d.scanning, key)
		d.scans[key] = cachedScan{found: found, at: time.Now()}
		run.found = found
		d.mu.Unlock()
		close(run.done)
	}()
	select {
	case <-run.done:
		return run.found
	case <-ctx.Done():
		return Found{}
	}
}
