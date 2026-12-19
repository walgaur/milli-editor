// Package git tells which files of the open folder changed since the last commit, and
// what a file was in the last commit. It runs the git command; without git, or outside a
// repository, there is nothing to tell. It never changes the repository (it doesn't even
// take git's optional locks, so it can't get in the way of git commands run meanwhile).
package git

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"time"

	"milli/internal/fsutil"
)

// Status codes of changed files.
const (
	Modified   = "M"
	Added      = "A" // new, and added to git
	Deleted    = "D"
	Renamed    = "R"
	Untracked  = "U" // new, not in git
	Conflicted = "C"
)

// MaxOriginal is the largest committed file returned by Original.
const MaxOriginal = 2 << 20

// timeout bounds each git command (a huge repository is better without markers than slow).
const timeout = 5 * time.Second

// Repo is a git repository seen from a folder in it.
type Repo struct {
	// Top is the repository's top folder, Prefix the folder's path inside it ("" or
	// "sub/dir/"), GitDir where git keeps its data (.git).
	Top, Prefix, GitDir string

	// guard switches off the filter commands the repository's own config defines (see
	// repoFilters); it is added to every git command run in it.
	guard []string
}

// Errors of Find and Original.
var (
	ErrNoGit       = errors.New("git is not installed")
	ErrInvalidPath = errors.New("invalid path")
)

// Find returns the repository holding dir, nil if there is none.
func Find(ctx context.Context, dir string) (*Repo, error) {
	if _, err := exec.LookPath("git"); err != nil {
		return nil, ErrNoGit
	}
	out, err := run(ctx, dir, "rev-parse", "--show-toplevel", "--show-prefix", "--absolute-git-dir")
	if err != nil {
		return nil, nil // not a repository (or one git won't use, e.g. owned by someone else)
	}
	lines := strings.Split(strings.TrimRight(string(out), "\n"), "\n")
	if len(lines) != 3 {
		return nil, nil
	}
	r := &Repo{Top: lines[0], Prefix: lines[1], GitDir: lines[2]}
	r.guard = repoFilters(ctx, r.Top)
	return r, nil
}

// repoFilters returns "-c" options that switch off every filter command defined by the
// repository's own config (.git/config, files it includes, per-worktree config).
//
// Opening a folder runs git status, and git runs a file's "clean" filter while checking
// whether the file changed. A downloaded project could define one as any command, so
// only the user's own (global and system) filters are kept, such as Git LFS's.
// core.fsmonitor, the other command a repository can set, is off for every command (run).
func repoFilters(ctx context.Context, top string) []string {
	out, err := run(ctx, top, "config", "--show-scope", "--includes", "--get-regexp", `^filter\..+\.(clean|smudge|process)$`)
	if err != nil {
		return nil // none (git config exits 1 when nothing matches)
	}
	var guard []string
	seen := map[string]bool{}
	for line := range strings.Lines(string(out)) {
		scope, rest, _ := strings.Cut(line, "\t")
		if scope != "local" && scope != "worktree" {
			continue
		}
		key, _, _ := strings.Cut(rest, " ")
		name := strings.TrimPrefix(key[:strings.LastIndexByte(key, '.')], "filter.")
		if seen[name] {
			continue
		}
		seen[name] = true
		for _, cmd := range []string{"clean", "smudge", "process"} {
			guard = append(guard, "-c", "filter."+name+"."+cmd+"=")
		}
	}
	return guard
}

// Change is a changed file: its status code, and for a renamed file its old path.
type Change struct {
	Code string
	From string // renamed from (relative to the folder; "" if it was outside it)
}

// Status returns the changed files below the folder, by path relative to it ("/"-separated).
// A folder that's new as a whole is listed with a trailing "/".
func (r *Repo) Status(ctx context.Context) (map[string]Change, error) {
	out, err := r.run(ctx, "status", "--porcelain=v2", "-z", "--untracked-files=normal", "--ignore-submodules=dirty", "--", r.pathspec())
	if err != nil {
		return nil, err
	}
	changes := map[string]Change{}
	fields := strings.Split(string(out), "\x00")
	for i := 0; i < len(fields); i++ {
		f := fields[i]
		if f == "" {
			continue
		}
		var code, path, from string
		switch f[0] {
		case '1': // 1 XY sub mH mI mW hH hI path
			parts := strings.SplitN(f, " ", 9)
			if len(parts) < 9 {
				continue
			}
			code, path = ordinary(parts[1]), parts[8]
		case '2': // 2 XY sub mH mI mW hH hI Xscore path, then the old path
			parts := strings.SplitN(f, " ", 10)
			if len(parts) < 10 {
				continue
			}
			code, path = Renamed, parts[9]
			if i+1 < len(fields) {
				i++
				from = fields[i]
			}
		case 'u': // u XY sub m1 m2 m3 mW h1 h2 h3 path
			parts := strings.SplitN(f, " ", 11)
			if len(parts) < 11 {
				continue
			}
			code, path = Conflicted, parts[10]
		case '?':
			code, path = Untracked, strings.TrimPrefix(f, "? ")
		default:
			continue
		}
		rel, ok := r.relative(path)
		if !ok {
			continue
		}
		c := Change{Code: code}
		if from != "" {
			c.From, _ = r.relative(from)
		}
		changes[rel] = c
	}
	return changes, nil
}

// ordinary turns a changed entry's XY (index, work tree) into a code.
func ordinary(xy string) string {
	if len(xy) != 2 {
		return Modified
	}
	switch {
	case xy[0] == 'D' || xy[1] == 'D':
		return Deleted
	case xy[0] == 'A':
		return Added
	case xy[0] == 'R':
		return Renamed
	}
	return Modified
}

// Original is a file as it is in the last commit.
type Original struct {
	// Exists is false for a file that isn't in the last commit (new, or no commit yet).
	Exists   bool
	Content  []byte
	Binary   bool
	TooLarge bool
}

// Original returns what rel (relative to the folder) is in the last commit.
func (r *Repo) Original(ctx context.Context, rel string) (Original, error) {
	if rel == "" || strings.HasPrefix(rel, "/") || strings.Contains("/"+rel+"/", "/../") || strings.ContainsAny(rel, "\n\r") {
		return Original{}, fmt.Errorf("%w: %q", ErrInvalidPath, rel)
	}
	// Missing: the file isn't in the last commit, or nothing was committed yet.
	found, size, content, err := r.catFile(ctx, "HEAD:"+r.Prefix+rel, MaxOriginal)
	if err != nil || !found {
		return Original{}, err
	}
	if size > MaxOriginal {
		return Original{Exists: true, TooLarge: true}, nil
	}
	if fsutil.LooksBinary(content) { // the same rule as for opening a file
		return Original{Exists: true, Binary: true}, nil
	}
	return Original{Exists: true, Content: content}, nil
}

// pathspec limits git to the folder.
func (r *Repo) pathspec() string {
	if r.Prefix == "" {
		return "."
	}
	return ":(top,literal)" + strings.TrimSuffix(r.Prefix, "/")
}

// relative turns a path from the repository's top into one relative to the folder.
func (r *Repo) relative(path string) (string, bool) {
	if r.Prefix == "" {
		return path, true
	}
	rest, ok := strings.CutPrefix(path, r.Prefix)
	return rest, ok && rest != ""
}

// run runs a git command in the repository's top folder, with its filters switched off.
func (r *Repo) run(ctx context.Context, args ...string) ([]byte, error) {
	return run(ctx, r.Top, append(slices.Clip(r.guard), args...)...)
}

// run runs a git command in dir. core.fsmonitor is always off: a repository's config can
// set it to any command, which git status would run.
func run(ctx context.Context, dir string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := command(ctx, dir, args...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("git %s: %w: %s", firstCommand(args), err, strings.TrimSpace(stderr.String()))
	}
	return out, nil
}

// command is a git command in dir, set up the safe way (see run).
func command(ctx context.Context, dir string, args ...string) *exec.Cmd {
	base := []string{"--no-optional-locks", "-c", "core.quotepath=off", "-c", "core.fsmonitor=false"}
	cmd := exec.CommandContext(ctx, "git", append(base, args...)...)
	cmd.Dir = dir
	cmd.Env = gitEnv()
	return cmd
}

// catFile reads one object with one git process: `cat-file --batch` answers
// "<name> missing", or "<oid> <type> <size>" and the content. A blob over limit bytes isn't
// read (its size says so). found is false for a missing object, or one that isn't a file.
func (r *Repo) catFile(ctx context.Context, name string, limit int) (found bool, size int, content []byte, err error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := command(ctx, r.Top, append(slices.Clip(r.guard), "cat-file", "--batch")...)
	cmd.Stdin = strings.NewReader(name + "\n")
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.StdoutPipe()
	if err != nil {
		return false, 0, nil, err
	}
	if err := cmd.Start(); err != nil {
		return false, 0, nil, err
	}
	defer func() {
		cancel() // a blob not read in full: git stops
		_ = cmd.Wait()
	}()
	br := bufio.NewReader(out)
	header, err := br.ReadString('\n')
	if err != nil {
		return false, 0, nil, fmt.Errorf("git cat-file: %w: %s", err, strings.TrimSpace(stderr.String()))
	}
	fields := strings.Fields(header)
	if len(fields) != 3 || fields[1] != "blob" { // "… missing", "… ambiguous", or a tree
		return false, 0, nil, nil
	}
	if size, err = strconv.Atoi(fields[2]); err != nil {
		return false, 0, nil, fmt.Errorf("git cat-file: size %q", fields[2])
	}
	if size > limit {
		return true, size, nil, nil
	}
	content = make([]byte, size)
	if _, err := io.ReadFull(br, content); err != nil {
		return false, 0, nil, fmt.Errorf("git cat-file: %w", err)
	}
	return true, size, content, nil
}

// firstCommand is the git subcommand in args (after any "-c name=value" options).
func firstCommand(args []string) string {
	for i := 0; i < len(args); i++ {
		if args[i] == "-c" {
			i++
			continue
		}
		return args[i]
	}
	return ""
}

// gitEnv is milli's environment without anything pointing git elsewhere, in English,
// and never asking for anything (a password, an editor).
func gitEnv() []string {
	var env []string
	for _, kv := range os.Environ() {
		name, _, _ := strings.Cut(kv, "=")
		switch name {
		case "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_CEILING_DIRECTORIES", "GIT_NAMESPACE":
			continue
		}
		env = append(env, kv)
	}
	return append(env, "LC_ALL=C", "GIT_TERMINAL_PROMPT=0", "GIT_OPTIONAL_LOCKS=0")
}
