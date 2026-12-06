package toolchain

import (
	"fmt"

	"milli/internal/language"
)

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
