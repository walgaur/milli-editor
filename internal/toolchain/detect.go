// Package toolchain finds the compilers and interpreters on this machine. For each language
// it lists every one it finds: on PATH by program name (python3.14, g++-14, clang++), in the
// usual install folders of version managers (pyenv, nvm, SDKMAN, …), and the programs the
// user added in Settings → Languages. Run uses the newest one, or the one picked in the top
// bar. Milli doesn't install them; when none is found it says which program it looked for.
package toolchain

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"milli/internal/api"
	"milli/internal/language"
)

const (
	versionTimeout = 5 * time.Second
	// versionWorkers bounds the version commands run at once while scanning.
	versionWorkers = 8
)

// Version is one compiler or interpreter found for a language.
type Version struct {
	// Path is the program as found or added (absolute). It is what runs, and what a pin in
	// the settings names: clang++ is a link to clang, and behaves as C++ only when run as
	// clang++, so the link is kept.
	Path string
	// Real is Path with symlinks resolved: the same program reached two ways is listed once.
	Real    string
	Family  string // "GCC", "Clang", "PyPy"; "" for the language's own interpreter
	Number  string // "3.14.0", "25.0.1", "26-ea"
	Line    string // first line of its version output
	Added   bool   // from the user's paths in Settings
	AddedAs string // the user's path as typed in Settings ("~/venv/bin/python"), when Added
	version version
}

// Label is how the version is shown: "3.14.0", or "GCC 14.2.0" when it has a family.
func (v Version) Label() string {
	if v.Family == "" {
		return v.Number
	}
	return v.Family + " " + v.Number
}

// Found is what a scan found for one language.
type Found struct {
	// Versions: the language's usual family first (GCC for C/C++), newest first.
	Versions []Version
	// Problems lists the user's paths that aren't in Versions, and why.
	Problems []api.AddedPath
	// Skipped lists the skipped folders with how many programs each hides.
	Skipped []api.SkippedFolder
}

// latest is the version used unless one is pinned: the newest of the first family.
func (f Found) latest() (Version, bool) {
	if len(f.Versions) == 0 {
		return Version{}, false
	}
	return f.Versions[0], true
}

// Status is the compiler or interpreter a run uses.
type Status struct {
	Available bool
	Command   []string // what runs, e.g. ["/usr/bin/python3.14"]
	Version   string   // first line of its version output
	// Program is the program used, or the usual one ("g++") when none was found.
	Program string
	// Pinned: the version picked in the top bar is used. PinMissing: one was picked but
	// isn't there any more, so the latest is used.
	Pinned, PinMissing bool
	Found              Found
}

// Detector finds toolchains. A scan (reading PATH and the install folders) is reused for a
// short time, so newly installed toolchains show up without restarting milli; version output
// is kept per program file until the file changes, so rescans run nothing new.
type Detector struct {
	ttl time.Duration
	now func() time.Time

	mu       sync.Mutex
	scans    map[string]cachedScan
	versions map[string]cachedVersion // by real path
	patterns map[string]*regexp.Regexp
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
		now:      time.Now,
		scans:    map[string]cachedScan{},
		versions: map[string]cachedVersion{},
		patterns: map[string]*regexp.Regexp{},
	}
}

// Refresh forgets the scans, so the next look sees what was installed or removed since.
func (d *Detector) Refresh() {
	d.mu.Lock()
	d.scans = map[string]cachedScan{}
	d.mu.Unlock()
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
	real, err := filepath.EvalSymlinks(program)
	if err != nil {
		return Version{}, false
	}
	for _, v := range f.Versions {
		if v.Real == real {
			return v, true
		}
	}
	return Version{}, false
}

// Find lists a language's compilers or interpreters, with the user's added paths and
// without what's in the skipped folders.
func (d *Detector) Find(ctx context.Context, def language.Definition, added, skip []string) Found {
	key := def.ID + "\x00" + strings.Join(added, "\x00") + "\x01" + strings.Join(skip, "\x00")
	d.mu.Lock()
	c, ok := d.scans[key]
	d.mu.Unlock()
	if ok && d.now().Sub(c.at) < d.ttl {
		return c.found
	}
	found := d.scan(ctx, def, added, skip)
	if ctx.Err() == nil { // don't keep a scan cut short by cancellation
		d.mu.Lock()
		d.scans[key] = cachedScan{found: found, at: d.now()}
		d.mu.Unlock()
	}
	return found
}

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
		add(candidate{path: program, real: real, family: d.familyOf(tc, filepath.Base(program)), added: true, addedAs: p})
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

// skipped holds the skipped folders, expanded ("~/" is home, no trailing slash).
type skipped []string

func skipFolders(skip []string) skipped {
	out := make(skipped, len(skip))
	for i, p := range skip {
		if dir, err := ExpandPath(p); err == nil && filepath.IsAbs(dir) {
			out[i] = filepath.Clean(dir)
		}
	}
	return out
}

// match returns the index of the skipped folder holding any of the paths, or -1.
func (s skipped) match(paths ...string) int {
	for i, dir := range s {
		for _, p := range paths {
			if dir != "" && (p == dir || strings.HasPrefix(p, dir+"/") || dir == "/") {
				return i
			}
		}
	}
	return -1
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
		if expanded, err := ExpandPath(pattern); err == nil {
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
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, e := range entries {
			family, ok := d.match(tc, e.Name())
			if !ok {
				continue
			}
			path := filepath.Join(dir, e.Name())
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

// check runs a candidate's version command and applies the language's requirements.
func (d *Detector) check(ctx context.Context, tc language.Toolchain, c candidate) (Version, string) {
	line, ok := d.versionLine(ctx, tc, c)
	if !ok {
		return Version{}, fmt.Sprintf("didn't answer %s", strings.Join(tc.VersionArgs, " "))
	}
	number, ver, ok := parseVersion(line)
	if !ok {
		return Version{}, fmt.Sprintf("no version number in %q", line)
	}
	if tc.MinMajor > 0 && ver.major() < tc.MinMajor {
		return Version{}, fmt.Sprintf("version %s is too old (needs %d or newer)", number, tc.MinMajor)
	}
	if tc.Needs != "" && !isProgram(filepath.Join(filepath.Dir(c.real), tc.Needs)) {
		return Version{}, fmt.Sprintf("no %s next to it (a runtime alone can't run source files)", tc.Needs)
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
	line, ok := runVersion(ctx, append([]string{c.path}, tc.VersionArgs...))
	if ctx.Err() == nil {
		d.mu.Lock()
		d.versions[c.real] = cachedVersion{mod: info.ModTime(), size: info.Size(), line: line, ok: ok}
		d.mu.Unlock()
	}
	return line, ok
}

// match reports whether a file name is one of the toolchain's programs, and its family.
func (d *Detector) match(tc language.Toolchain, name string) (string, bool) {
	for _, p := range tc.Programs {
		if d.pattern(p.Name).MatchString(name) {
			return p.Family, true
		}
	}
	return "", false
}

// familyOf is the family for an added program: by its name, else the usual family.
func (d *Detector) familyOf(tc language.Toolchain, name string) string {
	if family, ok := d.match(tc, name); ok {
		return family
	}
	if len(tc.Programs) > 0 {
		return tc.Programs[0].Family
	}
	return ""
}

func (d *Detector) pattern(expr string) *regexp.Regexp {
	d.mu.Lock()
	defer d.mu.Unlock()
	re, ok := d.patterns[expr]
	if !ok {
		re = regexp.MustCompile(`^(?:` + expr + `)$`) // definitions are checked by tests
		d.patterns[expr] = re
	}
	return re
}

// lookProgram turns a path from the settings into a program to run: "~/" is the home folder,
// a bare name is looked up on PATH. It must be an executable file.
func lookProgram(p string) (string, error) {
	program, err := ExpandPath(p)
	if err != nil {
		return "", err
	}
	if !strings.Contains(program, "/") {
		found, err := exec.LookPath(program)
		if err != nil {
			return "", errors.New("not found on PATH")
		}
		program = found
	}
	info, err := os.Stat(program)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return "", errors.New("not found")
	case err != nil:
		return "", errors.New("can't be read")
	case info.IsDir():
		return "", errors.New("is a folder, not a program")
	case info.Mode()&0o111 == 0:
		return "", errors.New("is not executable")
	}
	return program, nil
}

// isProgram reports whether path is an executable file (following links).
func isProgram(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir() && info.Mode()&0o111 != 0
}

// ExpandPath turns "~/" into the home folder.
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
	msg := fmt.Sprintf("%s not found (%s). Install it, or add its path in Settings → Languages.", what, st.Program)
	for _, p := range st.Found.Problems {
		if p.Problem != "" {
			msg += fmt.Sprintf(" The path added there, %s, %s.", p.Path, p.Problem)
		}
	}
	return msg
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
	return "", false
}
