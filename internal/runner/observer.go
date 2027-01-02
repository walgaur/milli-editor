package runner

import (
	"bytes"
	"path/filepath"
	"strings"

	"milli/internal/api"
)

// Stream says where a chunk of output came from.
type Stream int

// Output streams.
const (
	StreamCompile Stream = iota // the compiler's stdout and stderr
	StreamStdout
	StreamStderr
)

// Observer hears what happens during a run. Output can arrive from the program's stdout
// and stderr at the same time, so implementations must be safe for concurrent use; none of
// the methods may block for long.
type Observer interface {
	// Output is a chunk of output (p is only valid during the call).
	Output(stream Stream, p []byte)
	// Phase: compiling or running starts (api.PhaseCompiling, api.PhaseRunning).
	Phase(phase api.RunPhase)
	// CaseStart and CaseResult bracket test case i of a test case run: output in between
	// belongs to it.
	CaseStart(i int)
	CaseResult(i int, res api.RunResult)
}

// pathStripper removes the run's folder from text (in every spelling of it), so messages
// and output show the file's name rather than where Milli put it.
type pathStripper struct {
	needles  [][]byte // what's replaced: the folder's spellings, each ending with "/", …
	replacer *strings.Replacer
}

// newPathStripper strips dir. savedAs is the name the source has in there, shown as
// fileName when that differs (Java: a public class's file is named after it; Go: x_test.go wouldn't build), in paths and
// in stack traces ("(Main.java:3)").
func newPathStripper(dir, savedAs, fileName string) *pathStripper {
	dirs := []string{dir}
	if real, err := filepath.EvalSymlinks(dir); err == nil && real != dir {
		dirs = append(dirs, real)
	}
	s := &pathStripper{}
	var pairs []string // the first that fits wins
	replace := func(from, to string) {
		s.needles = append(s.needles, []byte(from))
		pairs = append(pairs, from, to)
	}
	if savedAs != fileName {
		for _, d := range dirs {
			replace(d+"/"+savedAs, fileName)
		}
		replace("("+savedAs+":", "("+fileName+":")
		replace("./"+savedAs+":", "./"+fileName+":") // go build's way
	}
	for _, d := range dirs {
		replace(d+"/", "")
	}
	s.replacer = strings.NewReplacer(pairs...)
	return s
}

func (s *pathStripper) string(text string) string { return s.replacer.Replace(text) }

// bytes strips p, returning p itself when there is nothing to strip (the usual case).
func (s *pathStripper) bytes(p []byte) []byte {
	for _, needle := range s.needles {
		if bytes.Contains(p, needle) {
			return []byte(s.replacer.Replace(string(p)))
		}
	}
	return p
}

// strippingObserver strips the run's folder from output and messages before passing them
// on. Chunks are stripped one by one: a path split across two chunks stays (rare, harmless).
type strippingObserver struct {
	next  Observer
	strip *pathStripper
}

func (s *strippingObserver) Output(stream Stream, p []byte) { s.next.Output(stream, s.strip.bytes(p)) }
func (s *strippingObserver) Phase(phase api.RunPhase)       { s.next.Phase(phase) }
func (s *strippingObserver) CaseStart(i int)                { s.next.CaseStart(i) }
func (s *strippingObserver) CaseResult(i int, res api.RunResult) {
	res.Message = s.strip.string(res.Message)
	s.next.CaseResult(i, res)
}
