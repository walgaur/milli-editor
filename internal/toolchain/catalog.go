package toolchain

import (
	"context"
	"slices"
	"strings"

	"milli/internal/api"
	"milli/internal/language"
)

// Catalog combines language definitions with toolchain availability.
type Catalog struct {
	langs    *language.Registry
	detector *Detector
	paths    func() map[string]string
}

// NewCatalog returns a Catalog over a registry and detector. paths returns the user's
// compiler/interpreter settings by language id (nil: none).
func NewCatalog(langs *language.Registry, detector *Detector, paths func() map[string]string) *Catalog {
	return &Catalog{langs: langs, detector: detector, paths: paths}
}

// List returns every language with its availability, in definition order.
func (c *Catalog) List(ctx context.Context) []api.Language {
	defs := c.langs.All()
	var paths map[string]string
	if c.paths != nil {
		paths = c.paths()
	}
	statuses := c.detector.DetectAll(ctx, defs, paths)
	out := make([]api.Language, 0, len(defs))
	for _, d := range defs {
		st := statuses[d.ID]
		out = append(out, api.Language{
			ID:             d.ID,
			Name:           d.Name,
			Extensions:     slices.Clone(d.Extensions),
			MonacoID:       d.MonacoID,
			Kind:           string(d.Kind),
			DefaultFlags:   d.DefaultFlags,
			Available:      st.Available,
			Version:        st.Version,
			Program:        st.Program,
			DefaultProgram: defaultProgram(d),
		})
	}
	return out
}

// defaultProgram is the language's first candidate, e.g. "g++".
func defaultProgram(d language.Definition) string {
	if len(d.Detect) == 0 || len(d.Detect[0].Command) == 0 {
		return ""
	}
	return strings.Join(d.Detect[0].Command, " ")
}
