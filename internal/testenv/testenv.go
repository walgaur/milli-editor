// Package testenv decides what a test does when something it needs isn't there (a compiler,
// git, cgroups): skip it on a machine without, but fail it where MILLI_TEST_REQUIRE asks for
// it. CI sets MILLI_TEST_REQUIRE=all, so a compiler missing there fails the run instead of
// quietly testing less.
package testenv

import (
	"os"
	"slices"
	"strings"
	"testing"
)

// Need is called when what a test needs isn't available: it skips the test, or fails it
// when MILLI_TEST_REQUIRE requires name.
func Need(t testing.TB, name, why string) {
	t.Helper()
	if Required(name) {
		t.Fatalf("%s: %s (MILLI_TEST_REQUIRE requires it)", name, why)
	}
	t.Skipf("%s: %s", name, why)
}

// Required reports whether MILLI_TEST_REQUIRE requires name: it lists names separated by
// commas ("c,cpp,cgroups"), or "all", from which "-name" takes one out ("all,-cgroups").
func Required(name string) bool {
	var list []string
	for item := range strings.SplitSeq(os.Getenv("MILLI_TEST_REQUIRE"), ",") {
		list = append(list, strings.TrimSpace(item))
	}
	if slices.Contains(list, "-"+name) {
		return false
	}
	return slices.Contains(list, "all") || slices.Contains(list, name)
}
