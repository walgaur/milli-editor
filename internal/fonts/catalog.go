package fonts

import (
	"cmp"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"milli/internal/api"
)

// cacheTTL bounds how long a scan is reused; a newly installed font shows up after that
// (or immediately with a refresh).
const cacheTTL = 5 * time.Minute

var fontExts = map[string]bool{".ttf": true, ".otf": true, ".ttc": true, ".otc": true}

// Catalog scans font directories and caches the family list.
type Catalog struct {
	dirs []string
	now  func() time.Time

	mu      sync.Mutex
	fonts   []api.Font
	scanned time.Time
}

// NewCatalog returns a catalog over the OS font directories.
func NewCatalog() *Catalog {
	return &Catalog{dirs: systemFontDirs(), now: time.Now}
}

// List returns installed font families, sorted by name. refresh forces a rescan.
func (c *Catalog) List(refresh bool) []api.Font {
	c.mu.Lock()
	defer c.mu.Unlock()
	if refresh || c.fonts == nil || c.now().Sub(c.scanned) > cacheTTL {
		c.fonts = scan(c.dirs)
		c.scanned = c.now()
	}
	return slices.Clone(c.fonts)
}

// scan reads every font file under dirs. A family counts as monospaced if any face is.
func scan(dirs []string) []api.Font {
	families := map[string]*api.Font{}
	seen := map[string]bool{}
	for _, dir := range dirs {
		_ = filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil // unreadable entry: skip it, keep scanning
			}
			if d.IsDir() || !fontExts[strings.ToLower(filepath.Ext(path))] {
				return nil
			}
			if real, err := filepath.EvalSymlinks(path); err == nil {
				if seen[real] {
					return nil
				}
				seen[real] = true
			}
			for _, f := range readFile(path) {
				// Names starting with "." are private system UI fonts (macOS).
				if strings.HasPrefix(f.family, ".") {
					continue
				}
				key := strings.ToLower(f.family)
				if existing, ok := families[key]; ok {
					existing.Monospace = existing.Monospace || f.monospace
				} else {
					families[key] = &api.Font{Family: f.family, Monospace: f.monospace}
				}
			}
			return nil
		})
	}
	out := make([]api.Font, 0, len(families))
	for _, f := range families {
		out = append(out, *f)
	}
	slices.SortFunc(out, func(a, b api.Font) int {
		return cmp.Compare(strings.ToLower(a.Family), strings.ToLower(b.Family))
	})
	return out
}

func readFile(path string) []face {
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	faces, err := readFaces(f)
	if err != nil {
		return nil
	}
	return faces
}
