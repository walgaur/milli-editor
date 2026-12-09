// Package about says what Milli is, who made it and how this copy was built. The build
// details come from the flags each way of building sets (-ldflags "-X main.…": the
// Makefile, GoReleaser for the GitHub releases, the Fedora COPR spec); a plain `go build`
// in the git checkout still gets the commit and its date from Go's build information.
package about

import (
	"cmp"
	"runtime/debug"
	"strings"

	"milli/internal/api"
)

// Build is how this copy was built, as set at build time.
type Build struct {
	Version string // "v0.0.4"; "dev" when not set
	Commit  string // a commit id
	Date    string // the commit's date (YYYY-MM-DD, or a longer RFC 3339 time)
	BuiltBy string // "github", "copr"; "" = built from source
}

// Who made Milli, and where to find it.
const (
	name        = "Milli"
	description = "A scratchpad for people who still write code."
	author      = "Gaurav Aggarwal"
	license     = "MIT"
	homepage    = "https://github.com/walgaur/milli-editor"
	issues      = homepage + "/issues"
)

// builders names the ways Milli is built (BuiltBy) for people.
var builders = map[string]string{
	"github": "GitHub release",
	"copr":   "Fedora COPR",
}

// Info is the About for this build.
func Info(b Build) api.About {
	commit, date := b.Commit, b.Date
	if commit == "" || date == "" {
		vcsCommit, vcsDate := fromBuildInfo()
		if commit == "" {
			commit = vcsCommit
		}
		if date == "" {
			date = vcsDate
		}
	}
	builtBy, ok := builders[b.BuiltBy]
	switch {
	case ok:
	case b.BuiltBy == "":
		builtBy = "From source"
	default:
		builtBy = b.BuiltBy
	}
	return api.About{
		Name:        name,
		Description: description,
		Version:     cmp.Or(b.Version, "dev"),
		Commit:      short(commit),
		Date:        day(date),
		BuiltBy:     builtBy,
		License:     license,
		Author:      author,
		Homepage:    homepage,
		Issues:      issues,
	}
}

// fromBuildInfo is the commit and its time Go records when building in a git checkout.
func fromBuildInfo() (commit, date string) {
	bi, ok := debug.ReadBuildInfo()
	if !ok {
		return "", ""
	}
	for _, s := range bi.Settings {
		switch s.Key {
		case "vcs.revision":
			commit = s.Value
		case "vcs.time":
			date = s.Value
		}
	}
	return commit, date
}

func short(commit string) string {
	if len(commit) > 7 {
		return commit[:7]
	}
	return commit
}

// day keeps the date of an RFC 3339 time ("2026-12-09T10:00:00Z" → "2026-12-09").
func day(date string) string {
	d, _, _ := strings.Cut(date, "T")
	return d
}
