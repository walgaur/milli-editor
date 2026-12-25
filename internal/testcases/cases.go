package testcases

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"

	"milli/internal/api"
)

// Errors returned by Put (and Folder.Attach).
var (
	ErrTooMany  = fmt.Errorf("at most %d test cases per file", api.MaxTestCases)
	ErrTooLarge = fmt.Errorf("a test case's input and expected output can be at most %d KB each", api.MaxTestBytes>>10)
	ErrBadID    = errors.New("test case ids must be unique and non-empty")
	// ErrChanged: the saved cases changed since the page read them (edited outside Milli,
	// a git pull); they aren't overwritten.
	ErrChanged = errors.New("the test cases changed on disk")
	// ErrUnreadable: a test case file can't be read (a typo, a merge conflict). It is
	// never overwritten; UnreadableError says which file and why.
	ErrUnreadable = errors.New("test cases can't be read")
)

// UnreadableError is a test case file that can't be read.
type UnreadableError struct {
	File   string // where it is, relative to the open folder
	Reason string
}

func (e *UnreadableError) Error() string {
	return fmt.Sprintf("%s can't be read: %s", e.File, e.Reason)
}

func (e *UnreadableError) Is(target error) bool { return target == ErrUnreadable }

// Validate checks the case limits (before saving).
func Validate(cases []api.TestCase) error {
	if err := validateList(cases); err != nil {
		return err
	}
	for _, c := range cases {
		if len(c.Input) > api.MaxTestBytes || len(c.Expected) > api.MaxTestBytes {
			return ErrTooLarge
		}
	}
	return nil
}

// validateList checks the number of cases and their ids. A file read with a larger case
// (written by hand, or before the limit) is still read: the page shows it as too large,
// and it's saved again once shorter.
func validateList(cases []api.TestCase) error {
	if len(cases) > api.MaxTestCases {
		return ErrTooMany
	}
	seen := make(map[string]bool, len(cases))
	for _, c := range cases {
		if c.ID == "" || len(c.ID) > 64 || seen[c.ID] {
			return ErrBadID
		}
		seen[c.ID] = true
	}
	return nil
}

// Version identifies a list of cases by what they say: their inputs, expected outputs and
// notes, in order (not their ids, nor how the file is laid out). No cases is "".
func Version(cases []api.TestCase) string {
	if blank(cases) {
		return ""
	}
	h := sha256.New()
	var n [8]byte
	for _, c := range cases {
		for _, s := range []string{c.Input, c.Expected, c.Note} {
			binary.LittleEndian.PutUint64(n[:], uint64(len(s)))
			h.Write(n[:])
			h.Write([]byte(s))
		}
	}
	return hex.EncodeToString(h.Sum(nil)[:12])
}

// blank reports whether cases say nothing: none, or only empty ones (the page always
// shows one case, empty at first). Blank cases aren't kept.
func blank(cases []api.TestCase) bool {
	for _, c := range cases {
		if !empty(c) {
			return false
		}
	}
	return true
}

// empty reports whether a case says nothing: no input, expected output or note.
func empty(c api.TestCase) bool { return c.Input == "" && c.Expected == "" && c.Note == "" }

// merge adds the cases of add after those of to, skipping ones to already has (same
// input and expected output, whatever their notes say) and empty ones. Ids are made
// unique. ErrTooMany when they don't fit.
func merge(to, add []api.TestCase) ([]api.TestCase, error) {
	if blank(to) {
		to = nil
	}
	out := append([]api.TestCase{}, to...)
	type key struct{ in, exp string }
	have := map[key]bool{}
	ids := map[string]bool{}
	for _, c := range to {
		have[key{c.Input, c.Expected}] = true
		ids[c.ID] = true
	}
	for _, c := range add {
		k := key{c.Input, c.Expected}
		if have[k] || empty(c) {
			continue
		}
		have[k] = true
		for i := 2; ids[c.ID]; i++ {
			c.ID = fmt.Sprintf("%s-%d", c.ID, i)
		}
		ids[c.ID] = true
		out = append(out, c)
	}
	if len(out) > api.MaxTestCases {
		return nil, ErrTooMany
	}
	return out, nil
}
