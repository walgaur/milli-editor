package language

import (
	"fmt"
	"path/filepath"
	"strings"
)

// Registry is the only way the rest of the code obtains language information.
type Registry struct {
	defs  []Definition
	byID  map[string]int
	byExt map[string]int
}

// NewRegistry builds a registry from definitions, rejecting duplicate ids or extensions.
func NewRegistry(defs []Definition) (*Registry, error) {
	r := &Registry{
		defs:  make([]Definition, 0, len(defs)),
		byID:  make(map[string]int, len(defs)),
		byExt: make(map[string]int),
	}
	for _, d := range defs {
		if d.ID == "" {
			return nil, fmt.Errorf("language definition %q has no id", d.Name)
		}
		if _, dup := r.byID[d.ID]; dup {
			return nil, fmt.Errorf("duplicate language id %q", d.ID)
		}
		if len(d.Run) == 0 || (d.Compiled() && len(d.Compile) == 0) {
			return nil, fmt.Errorf("language %q: missing command template", d.ID)
		}
		idx := len(r.defs)
		r.defs = append(r.defs, d)
		r.byID[d.ID] = idx
		for _, ext := range d.Extensions {
			ext = strings.ToLower(ext)
			if prev, dup := r.byExt[ext]; dup {
				return nil, fmt.Errorf("extension %q claimed by both %q and %q", ext, r.defs[prev].ID, d.ID)
			}
			r.byExt[ext] = idx
		}
	}
	return r, nil
}

// MustDefault returns the registry of built-in languages; it panics only on a
// programming error in definitions.go (covered by tests).
func MustDefault() *Registry {
	r, err := NewRegistry(Definitions())
	if err != nil {
		panic(err)
	}
	return r
}

// All returns every definition in declaration order.
func (r *Registry) All() []Definition {
	out := make([]Definition, len(r.defs))
	copy(out, r.defs)
	return out
}

// Get returns the definition with the given id.
func (r *Registry) Get(id string) (Definition, bool) {
	idx, ok := r.byID[id]
	if !ok {
		return Definition{}, false
	}
	return r.defs[idx], true
}

// ByFileName detects a language from a file name's extension (case-insensitive).
func (r *Registry) ByFileName(name string) (Definition, bool) {
	ext := strings.ToLower(filepath.Ext(name))
	if ext == "" {
		return Definition{}, false
	}
	idx, ok := r.byExt[ext]
	if !ok {
		return Definition{}, false
	}
	return r.defs[idx], true
}

// DefaultFlags maps each language id to its default flags string.
func (r *Registry) DefaultFlags() map[string]string {
	out := make(map[string]string, len(r.defs))
	for _, d := range r.defs {
		out[d.ID] = d.DefaultFlags
	}
	return out
}
