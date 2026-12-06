package language

import "testing"

// Mistakes in a definition fail when the registry is built, not during a run.
func TestRegistryChecksDefinitions(t *testing.T) {
	ok := Definition{ID: "x", Kind: Interpreted, Run: []string{PlaceholderTool, PlaceholderSrc},
		Toolchain: Toolchain{Programs: []Program{{Name: `x\d+`}}}}
	r, err := NewRegistry([]Definition{ok})
	if err != nil {
		t.Fatal(err)
	}
	def, _ := r.Get("x")
	if !def.Toolchain.Programs[0].Matches("x12") || def.Toolchain.Programs[0].Matches("ax12") {
		t.Fatal("program patterns match the whole name")
	}
	badPattern := ok
	badPattern.Toolchain.Programs = []Program{{Name: `x(`}}
	if _, err := NewRegistry([]Definition{badPattern}); err == nil {
		t.Fatal("a bad program pattern was accepted")
	}
	badPlaceholder := ok
	badPlaceholder.Run = []string{"{tools}", PlaceholderSrc}
	if _, err := NewRegistry([]Definition{badPlaceholder}); err == nil {
		t.Fatal("an unknown placeholder was accepted")
	}
}
