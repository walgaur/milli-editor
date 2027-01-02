package language

import (
	"errors"
	"fmt"
	"path/filepath"
	"strings"
)

// Vars are the values substituted into a command template.
type Vars struct {
	Tool []string // detected toolchain invocation
	// ToolDir is the folder the tool really is in (links followed), for {tool:NAME}.
	ToolDir string
	Flags   []string // parsed user flags
	Src     string
	Out     string
	Entry   string
	// Helper is the path of the language's helper source in the run's folder ("" = none).
	Helper string
	Memory []string // the flags for the run's memory limit
}

// Expand turns a command template into an argument array. Placeholders must be whole
// arguments ("{flags}" and "{tool}" may expand to several arguments, or none).
func Expand(template []string, v Vars) ([]string, error) {
	args := make([]string, 0, len(template)+len(v.Flags)+len(v.Tool))
	for _, t := range template {
		switch t {
		case PlaceholderTool:
			if len(v.Tool) == 0 {
				return nil, errors.New("template uses {tool} but no toolchain was resolved")
			}
			args = append(args, v.Tool...)
		case PlaceholderFlags:
			args = append(args, v.Flags...)
		case PlaceholderLibs:
			for _, f := range v.Flags {
				if strings.HasPrefix(f, "-l") {
					args = append(args, f)
				}
			}
		case PlaceholderSrc:
			args = append(args, v.Src)
		case PlaceholderOut:
			args = append(args, v.Out)
		case PlaceholderEntry:
			if v.Entry == "" {
				return nil, errors.New("template uses {entry} but the source has none")
			}
			args = append(args, v.Entry)
		case PlaceholderHelper:
			if v.Helper != "" {
				args = append(args, v.Helper)
			}
		case PlaceholderMemory:
			args = append(args, v.Memory...)
		default:
			if name, ok := siblingName(t); ok {
				if v.ToolDir == "" {
					return nil, fmt.Errorf("template uses %s but no toolchain was resolved", t)
				}
				args = append(args, filepath.Join(v.ToolDir, name))
				continue
			}
			if strings.Contains(t, "{") && strings.Contains(t, "}") {
				return nil, fmt.Errorf("unknown or embedded placeholder in template argument %q", t)
			}
			args = append(args, t)
		}
	}
	if len(args) == 0 {
		return nil, errors.New("template expanded to an empty command")
	}
	return args, nil
}

// ParseFlags splits a user flags string into arguments without invoking a shell.
// Whitespace separates arguments; single and double quotes group them. A backslash
// escapes a following quote, backslash or whitespace character; any other backslash is
// kept literally (e.g. in a regex flag value).
func ParseFlags(s string) ([]string, error) {
	var (
		args    []string
		cur     strings.Builder
		inArg   bool
		quote   rune // 0, '\'' or '"'
		escaped bool
	)
	for _, r := range s {
		switch {
		case escaped:
			if !isEscapable(r, quote) {
				cur.WriteRune('\\')
			}
			cur.WriteRune(r)
			escaped = false
		case r == '\\' && quote != '\'':
			escaped = true
			inArg = true
		case quote != 0:
			if r == quote {
				quote = 0
			} else {
				cur.WriteRune(r)
			}
		case r == '\'' || r == '"':
			quote = r
			inArg = true
		case r == ' ' || r == '\t' || r == '\n' || r == '\r':
			if inArg {
				args = append(args, cur.String())
				cur.Reset()
				inArg = false
			}
		default:
			cur.WriteRune(r)
			inArg = true
		}
	}
	if escaped {
		cur.WriteRune('\\')
	}
	if quote != 0 {
		return nil, fmt.Errorf("unterminated %c quote in flags", quote)
	}
	if inArg {
		args = append(args, cur.String())
	}
	return args, nil
}

func isEscapable(r, quote rune) bool {
	if quote == '"' {
		return r == '"' || r == '\\'
	}
	return r == '"' || r == '\'' || r == '\\' || r == ' ' || r == '\t'
}
