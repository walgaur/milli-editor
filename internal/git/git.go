// Package git tells which files of the open folder changed since the last commit, and
// what a file was in the last commit. It runs the git command; without git, or outside a
// repository, there is nothing to tell. It never changes the repository (it doesn't even
// take git's optional locks, so it can't get in the way of git commands run meanwhile).
package git

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"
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
}

// ErrNoGit is returned by Find when git isn't installed.
var ErrNoGit = errors.New("git is not installed")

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
	return &Repo{Top: lines[0], Prefix: lines[1], GitDir: lines[2]}, nil
}

// Change is a changed file: its status code, and for a renamed file its old path.
type Change struct {
	Code string
	From string // renamed from (relative to the folder; "" if it was outside it)
}

// Status returns the changed files below the folder, by path relative to it ("/"-separated).
// A folder that's new as a whole is listed with a trailing "/".
func (r *Repo) Status(ctx context.Context) (map[string]Change, error) {
	out, err := run(ctx, r.Top, "status", "--porcelain=v2", "-z", "--untracked-files=normal", "--ignore-submodules=dirty", "--", r.pathspec())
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
	if rel == "" || strings.HasPrefix(rel, "/") || strings.Contains("/"+rel+"/", "/../") {
		return Original{}, fmt.Errorf("invalid path %q", rel)
	}
	object := "HEAD:" + r.Prefix + rel
	size, err := run(ctx, r.Top, "cat-file", "-s", object)
	if err != nil {
		return Original{}, nil // not in the last commit
	}
	n, err := strconv.Atoi(strings.TrimSpace(string(size)))
	if err != nil {
		return Original{}, fmt.Errorf("size of %s: %w", rel, err)
	}
	if n > MaxOriginal {
		return Original{Exists: true, TooLarge: true}, nil
	}
	content, err := run(ctx, r.Top, "cat-file", "blob", object)
	if err != nil {
		return Original{}, err
	}
	if bytes.IndexByte(content[:min(len(content), 8000)], 0) >= 0 {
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

func run(ctx context.Context, dir string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", append([]string{"--no-optional-locks", "-c", "core.quotepath=off"}, args...)...)
	cmd.Dir = dir
	cmd.Env = gitEnv()
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("git %s: %w: %s", args[0], err, strings.TrimSpace(stderr.String()))
	}
	return out, nil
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
