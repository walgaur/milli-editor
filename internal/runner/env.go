package runner

import (
	"os"
	"slices"
	"strings"

	"milli/internal/process"
)

// programEnv is the environment a program runs with: Milli's, made steady, whatever shell
// or service Milli was started from. Its output goes to Milli's panel, not a terminal, so
// colour isn't forced on (raw escape codes would show) and TERM says so; systemd's and
// Milli's own variables are left out; a UTF-8 locale is set when there's none. extra (the
// language's own, e.g. PYTHONUNBUFFERED) is added last.
func programEnv(base, extra []string) []string {
	out := make([]string, 0, len(base)+len(extra)+3)
	locale := false
	for _, kv := range base {
		name, _, _ := strings.Cut(kv, "=")
		if process.ServiceVar(name) || forcedColour(name) || terminalVar(name) {
			continue
		}
		if name == "LANG" || name == "LC_ALL" || name == "LC_CTYPE" {
			locale = true
		}
		out = append(out, kv)
	}
	out = append(out, "NO_COLOR=1", "TERM=dumb")
	if !locale {
		out = append(out, "LANG=C.UTF-8")
	}
	return append(out, extra...)
}

// forcedColour: variables that turn colour on even when output isn't a terminal.
func forcedColour(name string) bool {
	return slices.Contains([]string{"FORCE_COLOR", "CLICOLOR_FORCE", "PY_COLORS", "PYTHON_COLORS", "NO_COLOR"}, name)
}

// terminalVar: what the terminal Milli was started from says about itself.
func terminalVar(name string) bool {
	return slices.Contains([]string{"TERM", "COLORTERM", "TERM_PROGRAM", "TERM_PROGRAM_VERSION", "COLUMNS", "LINES"}, name)
}

// environ is Milli's environment (a variable for tests).
var environ = os.Environ
