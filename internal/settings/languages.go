package settings

import (
	"errors"
	"fmt"
	"path"
	"slices"
	"strings"

	"milli/internal/api"
)

// languagesRule checks each language's settings: the programs added (Paths), the version
// picked (Program) and the folders to skip (Skip). Flags are free text.
var languagesRule = rule{
	path: "languages", kind: kindSpecial,
	validate: func(s *api.Settings) error {
		var errs []error
		for id, ls := range s.Languages {
			if err := checkToolPath(ls.Program); err != nil {
				errs = append(errs, fmt.Errorf("languages.%s.program: %w", id, err))
			}
			if len(ls.Paths) > Rules.MaxToolPaths {
				errs = append(errs, fmt.Errorf("languages.%s.paths: at most %d", id, Rules.MaxToolPaths))
			}
			for i, p := range ls.Paths {
				if p == "" {
					errs = append(errs, fmt.Errorf("languages.%s.paths[%d]: empty", id, i))
				} else if err := checkToolPath(p); err != nil {
					errs = append(errs, fmt.Errorf("languages.%s.paths[%d]: %w", id, i, err))
				}
			}
			if len(ls.Skip) > Rules.MaxToolPaths {
				errs = append(errs, fmt.Errorf("languages.%s.skip: at most %d", id, Rules.MaxToolPaths))
			}
			for i, p := range ls.Skip {
				if err := checkFolder(p); err != nil {
					errs = append(errs, fmt.Errorf("languages.%s.skip[%d]: %w", id, i, err))
				}
			}
		}
		return errors.Join(errs...)
	},
	repair: func(s, _ *api.Settings) {
		for id, ls := range s.Languages {
			s.Languages[id] = repairLanguage(ls)
		}
	},
}

// repairLanguage trims the paths and folders, drops invalid ones and duplicates, and keeps
// at most MaxToolPaths of each.
func repairLanguage(ls api.LanguageSettings) api.LanguageSettings {
	var paths []string
	for _, p := range ls.Paths {
		p = strings.TrimSpace(p)
		if p != "" && checkToolPath(p) == nil && !slices.Contains(paths, p) && len(paths) < Rules.MaxToolPaths {
			paths = append(paths, p)
		}
	}
	ls.Paths = paths
	var skip []string
	for _, p := range ls.Skip {
		p = strings.TrimSpace(p)
		if len(p) > 1 {
			p = strings.TrimRight(p, "/")
		}
		if checkFolder(p) == nil && !slices.Contains(skip, p) && len(skip) < Rules.MaxToolPaths {
			skip = append(skip, p)
		}
	}
	ls.Skip = skip
	ls.Program = strings.TrimSpace(ls.Program)
	if checkToolPath(ls.Program) != nil {
		ls.Program = ""
	}
	return ls
}

// checkToolPath accepts "" (find the usual program), a program name on PATH ("python3.12"),
// or a full path ("/opt/jdk/bin/java", "~/venvs/ml/bin/python"). Relative paths are refused:
// they would depend on the folder Milli was started from.
//
// The page has the same check (web/src/state/settingsDefaults.ts); TestRulesFile writes
// examples of both checks for the page's tests, so the two can't drift apart.
func checkToolPath(p string) error {
	switch {
	case p == "":
		return nil
	case len(p) > Rules.MaxPathLength:
		return errors.New("too long")
	case strings.ContainsAny(p, "\x00\n\r"):
		return errors.New("must be a single line")
	case strings.TrimSpace(p) != p:
		return errors.New("has spaces at the start or end")
	case strings.Contains(p, "/") && !strings.HasPrefix(p, "/") && !strings.HasPrefix(p, "~/"):
		return errors.New("must be a program name (python3) or a full path (/usr/bin/python3, ~/bin/python)")
	}
	return nil
}

// checkFolder checks a folder or pattern to skip: "/opt/python", "~/.local/share/uv",
// "*/uv/*", "uv" ("*" within a name, "**" any folders; without a leading / it matches at
// any depth).
func checkFolder(p string) error {
	switch {
	case p == "":
		return errors.New("empty")
	case len(p) > Rules.MaxPathLength:
		return errors.New("too long")
	case strings.ContainsAny(p, "\x00\n\r"):
		return errors.New("must be a single line")
	case strings.Trim(p, "/*~") == "":
		return errors.New("would skip everything")
	}
	for name := range strings.SplitSeq(p, "/") {
		if _, err := path.Match(name, ""); err != nil {
			return fmt.Errorf("bad pattern %q", name)
		}
	}
	return nil
}
