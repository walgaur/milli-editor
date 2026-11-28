package toolchain

import (
	"context"
	"slices"

	"milli/internal/api"
	"milli/internal/language"
)

// Catalog combines language definitions with toolchain availability.
type Catalog struct {
	langs    *language.Registry
	detector *Detector
}

// NewCatalog returns a Catalog over a registry and detector.
func NewCatalog(langs *language.Registry, detector *Detector) *Catalog {
	return &Catalog{langs: langs, detector: detector}
}

// List returns every language with its availability, in definition order.
func (c *Catalog) List(ctx context.Context) []api.Language {
	defs := c.langs.All()
	statuses := c.detector.DetectAll(ctx, defs)
	out := make([]api.Language, 0, len(defs))
	for _, d := range defs {
		st := statuses[d.ID]
		out = append(out, api.Language{
			ID:           d.ID,
			Name:         d.Name,
			Extensions:   slices.Clone(d.Extensions),
			MonacoID:     d.MonacoID,
			Kind:         string(d.Kind),
			DefaultFlags: d.DefaultFlags,
			Available:    st.Available,
			Version:      st.Version,
		})
	}
	return out
}
