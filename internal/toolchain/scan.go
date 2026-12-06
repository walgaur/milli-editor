package toolchain

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"milli/internal/api"
	"milli/internal/language"
)

// candidate is a program that may be a toolchain, before its version is known.
type candidate struct {
	path, real, family string
	added              bool
	addedAs            string
}

func (d *Detector) scan(ctx context.Context, def language.Definition, added, skip []string) Found {
	tc := def.Toolchain
	var found Found
	folders := skipFolders(skip)
	hidden := make([]map[string]bool, len(skip)) // programs (real paths) each folder hides
	var cands []candidate
	seen := map[string]int{} // real path → index in cands

	add := func(c candidate) {
		if i, dup := seen[c.real]; dup {
			// The same program reached another way: keep the user's, else the one that isn't
			// a link (java-25/bin/java over /usr/bin/java), else the first found.
			if (c.added && !cands[i].added) || (!cands[i].added && c.path == c.real && cands[i].path != cands[i].real) {
				cands[i] = c
			}
			return
		}
		seen[c.real] = len(cands)
		cands = append(cands, c)
	}

	// The user's paths first: each must be one program that works.
	problem := map[string]string{}
	for _, p := range added {
		program, err := lookProgram(p)
		if err != nil {
			problem[p] = err.Error()
			continue
		}
		real, err := filepath.EvalSymlinks(program)
		if err != nil {
			problem[p] = "not found"
			continue
		}
		add(candidate{path: program, real: real, family: familyOf(tc, filepath.Base(program)), added: true, addedAs: p})
	}
	for _, c := range d.discover(tc) {
		// Inside a skipped folder, or a link into one: not listed, and its version isn't
		// asked for (the user's own paths always are listed).
		if i := folders.match(c.path, c.real); i >= 0 {
			if hidden[i] == nil {
				hidden[i] = map[string]bool{}
			}
			hidden[i][c.real] = true
			continue
		}
		add(c)
	}

	// Versions, a few at a time.
	versions := make([]Version, len(cands))
	errs := make([]string, len(cands))
	sem := make(chan struct{}, versionWorkers)
	var wg sync.WaitGroup
	for i, c := range cands {
		wg.Go(func() {
			sem <- struct{}{}
			defer func() { <-sem }()
			versions[i], errs[i] = d.check(ctx, tc, c)
		})
	}
	wg.Wait()

	var list []Version
	for i, v := range versions {
		if errs[i] != "" {
			if cands[i].added {
				problem[cands[i].addedAs] = errs[i]
			}
			continue
		}
		list = append(list, v)
	}

	// A version the user added replaces a found one with the same number.
	mine := map[string]bool{}
	for _, v := range list {
		if v.Added {
			mine[v.Family+"\x00"+v.Number] = true
		}
	}
	list = slices.DeleteFunc(list, func(v Version) bool { return !v.Added && mine[v.Family+"\x00"+v.Number] })

	// The usual family first (GCC before Clang), then by the order of Programs; newest first.
	rank := func(family string) int {
		for i, p := range tc.Programs {
			if p.Family == family {
				return i
			}
		}
		return len(tc.Programs)
	}
	slices.SortStableFunc(list, func(a, b Version) int {
		if ra, rb := rank(a.Family), rank(b.Family); ra != rb {
			return ra - rb
		}
		if c := compareVersions(b.version, a.version); c != 0 {
			return c
		}
		return strings.Compare(a.Path, b.Path)
	})
	found.Versions = list

	for _, p := range added {
		found.Problems = append(found.Problems, api.AddedPath{Path: p, Problem: problem[p]})
	}
	for i, p := range skip {
		found.Skipped = append(found.Skipped, api.SkippedFolder{Path: p, Hidden: len(hidden[i])})
	}
	return found
}

// discover lists the programs on PATH and in the language's install folders whose names fit.
func (d *Detector) discover(tc language.Toolchain) []candidate {
	var dirs []string
	for _, dir := range filepath.SplitList(os.Getenv("PATH")) {
		if dir != "" && filepath.IsAbs(dir) {
			dirs = append(dirs, dir)
		}
	}
	for _, pattern := range tc.Dirs {
		if expanded, err := expandPath(pattern); err == nil {
			matches, _ := filepath.Glob(expanded)
			dirs = append(dirs, matches...)
		}
	}
	var out []candidate
	seenDir := map[string]bool{}
	for _, dir := range dirs {
		// Version manager shims pick a version by the current folder: confusing here.
		if seenDir[dir] || filepath.Base(dir) == "shims" || strings.Contains(dir, "/shims/") {
			continue
		}
		seenDir[dir] = true
		for _, name := range d.listDir(dir) {
			family, ok := match(tc, name)
			if !ok {
				continue
			}
			path := filepath.Join(dir, name)
			if !isProgram(path) {
				continue
			}
			real, err := filepath.EvalSymlinks(path)
			if err != nil {
				continue
			}
			out = append(out, candidate{path: path, real: real, family: family})
		}
	}
	return out
}

// match reports whether a file name is one of the toolchain's programs, and its family.
func match(tc language.Toolchain, name string) (string, bool) {
	for _, p := range tc.Programs {
		if p.Matches(name) {
			return p.Family, true
		}
	}
	return "", false
}

// familyOf is the family for an added program: by its name, else the usual family.
func familyOf(tc language.Toolchain, name string) string {
	if family, ok := match(tc, name); ok {
		return family
	}
	if len(tc.Programs) > 0 {
		return tc.Programs[0].Family
	}
	return ""
}

// cachedDir is a folder's file names, kept until the folder changes.
type cachedDir struct {
	mod   time.Time
	names []string
}

// listDir returns the names in a folder. Rescans read PATH's folders again (/usr/bin
// has thousands of entries), so a listing is reused while the folder's modification time
// is the same: installing or removing a program changes it.
func (d *Detector) listDir(dir string) []string {
	info, err := os.Stat(dir)
	if err != nil {
		return nil
	}
	d.mu.Lock()
	c, ok := d.dirs[dir]
	d.mu.Unlock()
	if ok && c.mod.Equal(info.ModTime()) {
		return c.names
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	names := make([]string, len(entries))
	for i, e := range entries {
		names[i] = e.Name()
	}
	d.mu.Lock()
	d.dirs[dir] = cachedDir{mod: info.ModTime(), names: names}
	d.mu.Unlock()
	return names
}
