package language

import (
	"fmt"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

// placeholders are the ones Expand knows (template.go).
var placeholders = []string{PlaceholderTool, PlaceholderFlags, PlaceholderLibs, PlaceholderSrc,
	PlaceholderOut, PlaceholderEntry, PlaceholderHelper, PlaceholderMemory}

// Registry is the only way the rest of the code obtains language information.
type Registry struct {
	defs  []Definition
	byID  map[string]int
	byExt map[string]int
}

// NewRegistry builds a registry from definitions. It rejects duplicate ids or extensions,
// program names and version patterns that aren't valid, and unknown placeholders in commands, so a
// mistake in definitions.go fails at startup (and in tests), never during a run.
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
		for _, command := range d.commands() {
			if len(command) == 0 {
				return nil, fmt.Errorf("language %q: missing command template", d.ID)
			}
			for _, arg := range command {
				if name, ok := siblingName(arg); ok {
					if !slices.Contains(d.Toolchain.Needs, name) {
						return nil, fmt.Errorf("language %q: %s is used but isn't in its toolchain's Needs", d.ID, arg)
					}
				} else if strings.HasPrefix(arg, "{") && !slices.Contains(placeholders, arg) {
					return nil, fmt.Errorf("language %q: unknown placeholder %s", d.ID, arg)
				}
			}
		}
		if !d.Compiled() && slices.Contains(d.Run, PlaceholderOut) {
			return nil, fmt.Errorf("language %q: it runs %s but has no build step", d.ID, PlaceholderOut)
		}
		if d.Prepare == nil && slices.Contains(slices.Concat(d.commands()...), PlaceholderEntry) {
			return nil, fmt.Errorf("language %q: %s needs a Prepare that finds it", d.ID, PlaceholderEntry)
		}
		if d.Memory == nil && slices.Contains(slices.Concat(d.commands()...), PlaceholderMemory) {
			return nil, fmt.Errorf("language %q: %s needs a Memory that gives its flags", d.ID, PlaceholderMemory)
		}
		if pattern := d.Toolchain.VersionPattern; pattern != "" {
			re, err := regexp.Compile(pattern)
			if err != nil || re.NumSubexp() < 1 {
				return nil, fmt.Errorf("language %q: version pattern %q needs to be valid and have a group", d.ID, pattern)
			}
			d.Toolchain.versionRE = re
		}
		d.Toolchain.Programs = slices.Clone(d.Toolchain.Programs)
		for i, p := range d.Toolchain.Programs {
			re, err := regexp.Compile(`^(?:` + p.Name + `)$`)
			if err != nil {
				return nil, fmt.Errorf("language %q: program name %q: %w", d.ID, p.Name, err)
			}
			d.Toolchain.Programs[i].re = re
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
