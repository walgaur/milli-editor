package toolchain

import (
	"path"
	"strings"
)

// A skip entry is a folder or a pattern, matched against a program's path (and, for a
// link, its target):
//
//   - "/opt/python" or "~/.local/share/uv": that folder.
//   - "*" matches within one name, "?" one character, "[…]" a set; "**" any number of
//     folders: "/usr/lib/jvm/java-8*", "~/.pyenv/versions/3.9*".
//   - Without a leading "/" or "~/" it matches at any depth: "uv", "*/uv/*", ".venv".
//
// A matching folder hides everything inside it; a matching file name hides that program.
type skipPattern []string // the pattern's names; "**" matches any number of folders

// skipped holds the compiled skip entries; a nil pattern (an entry that can't be used)
// matches nothing.
type skipped []skipPattern

func skipFolders(skip []string) skipped {
	out := make(skipped, len(skip))
	for i, p := range skip {
		out[i] = compileSkip(p)
	}
	return out
}

func compileSkip(p string) skipPattern {
	if strings.HasPrefix(p, "~/") {
		expanded, err := ExpandPath(p)
		if err != nil {
			return nil
		}
		p = expanded
	}
	anchored := strings.HasPrefix(p, "/")
	var names []string
	if !anchored {
		names = append(names, "**")
	}
	for name := range strings.SplitSeq(p, "/") {
		if name == "" || name == "." {
			continue
		}
		if _, err := path.Match(name, ""); err != nil {
			return nil // bad pattern
		}
		if name == "**" && len(names) > 0 && names[len(names)-1] == "**" {
			continue
		}
		names = append(names, name)
	}
	if len(names) == 0 {
		names = []string{} // "/": everything
	}
	return names
}

// match returns the index of the first entry matching any of the paths, or -1.
func (s skipped) match(paths ...string) int {
	for i, pat := range s {
		if pat == nil {
			continue
		}
		for _, p := range paths {
			if pat.matches(p) {
				return i
			}
		}
	}
	return -1
}

// matches reports whether the absolute path p, or a folder it's in, fits the pattern.
func (pat skipPattern) matches(p string) bool {
	var names []string
	for name := range strings.SplitSeq(p, "/") {
		if name != "" {
			names = append(names, name)
		}
	}
	if len(pat) == 0 {
		return true
	}
	for n := 1; n <= len(names); n++ {
		if matchNames(pat, names[:n]) {
			return true
		}
	}
	return false
}

// matchNames matches a whole path, name by name; "**" takes any number of names.
func matchNames(pat, names []string) bool {
	for len(pat) > 0 {
		if pat[0] == "**" {
			for k := 0; k <= len(names); k++ {
				if matchNames(pat[1:], names[k:]) {
					return true
				}
			}
			return false
		}
		if len(names) == 0 {
			return false
		}
		if ok, _ := path.Match(pat[0], names[0]); !ok {
			return false
		}
		pat, names = pat[1:], names[1:]
	}
	return len(names) == 0
}
