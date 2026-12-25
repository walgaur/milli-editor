package toolchain

import (
	"context"
	"os"
	"slices"
	"strings"
	"sync"

	"milli/internal/api"
	"milli/internal/language"
)

// Catalog combines language definitions with the toolchains found for them.
type Catalog struct {
	langs    *language.Registry
	detector *Detector
	settings func() map[string]api.LanguageSettings
}

// NewCatalog returns a Catalog over a registry and detector. settings returns the user's
// language settings by id (nil: none).
func NewCatalog(langs *language.Registry, detector *Detector, settings func() map[string]api.LanguageSettings) *Catalog {
	return &Catalog{langs: langs, detector: detector, settings: settings}
}

// Refresh makes the next List look for toolchains again.
func (c *Catalog) Refresh() { c.detector.Refresh() }

// List returns every language with its toolchains, in definition order.
func (c *Catalog) List(ctx context.Context) []api.Language {
	defs := c.langs.All()
	var all map[string]api.LanguageSettings
	if c.settings != nil {
		all = c.settings()
	}
	statuses := make([]Status, len(defs))
	var wg sync.WaitGroup
	for i, d := range defs {
		wg.Go(func() { statuses[i] = c.detector.Resolve(ctx, d, all[d.ID]) })
	}
	wg.Wait()

	home, _ := os.UserHomeDir()
	out := make([]api.Language, 0, len(defs))
	for i, d := range defs {
		st := statuses[i]
		lang := api.Language{
			ID:             d.ID,
			Name:           d.Name,
			Extensions:     slices.Clone(d.Extensions),
			MonacoID:       d.MonacoID,
			Kind:           string(d.Kind()),
			DefaultFlags:   d.DefaultFlags,
			Available:      st.Available,
			Version:        st.Version,
			Program:        tildePath(st.Program, home),
			DefaultProgram: d.Toolchain.Usual,
			Versions:       []api.LanguageVersion{},
			PinMissing:     st.PinMissing,
			AddedPaths:     st.Found.Problems,
		}
		if lang.AddedPaths == nil {
			lang.AddedPaths = []api.AddedPath{}
		}
		lang.Skipped = st.Found.Skipped
		if lang.Skipped == nil {
			lang.Skipped = []api.SkippedFolder{}
		}
		for _, v := range st.Found.Versions {
			lang.Versions = append(lang.Versions, api.LanguageVersion{
				ID:      v.Path,
				Program: tildePath(v.Path, home),
				Label:   v.Label(),
				Line:    v.Line,
				Added:   v.Added,
				AddedAs: v.AddedAs,
			})
		}
		if st.Available {
			lang.Selected = st.Command[0]
		}
		out = append(out, lang)
	}
	return out
}

// tildePath shows a path in the home folder as "~/…".
func tildePath(p, home string) string {
	if home != "" && home != "/" {
		if rest, ok := strings.CutPrefix(p, home+"/"); ok {
			return "~/" + rest
		}
	}
	return p
}
