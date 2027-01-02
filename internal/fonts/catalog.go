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

// cacheTTL is how long a scan is trusted. After that the list is still answered at once,
// and a new scan runs in the background; a refresh scans before answering.
const cacheTTL = 5 * time.Minute

var fontExts = map[string]bool{".ttf": true, ".otf": true, ".ttc": true, ".otc": true}

// Catalog scans font directories and caches the family list.
type Catalog struct {
	dirs []string
	now  func() time.Time

	mu       sync.Mutex
	fonts    []api.Font
	scanned  time.Time
	scanning bool // a background scan is under way
}

// NewCatalog returns a catalog over this machine's font directories.
func NewCatalog() *Catalog {
	return &Catalog{dirs: systemFontDirs(), now: time.Now}
}

// List returns installed font families, sorted by name. refresh scans first (a font just
// installed); otherwise only the first call waits for a scan.
func (c *Catalog) List(refresh bool) []api.Font {
	c.mu.Lock()
	defer c.mu.Unlock()
	switch {
	case refresh || c.fonts == nil:
		c.fonts, c.scanned = scan(c.dirs), c.now()
	case c.now().Sub(c.scanned) > cacheTTL && !c.scanning:
		c.scanning = true
		go func() {
			fonts := scan(c.dirs)
			c.mu.Lock()
			c.fonts, c.scanned, c.scanning = fonts, c.now(), false
			c.mu.Unlock()
		}()
	}
	return slices.Clone(c.fonts)
}

// scan reads every font file under dirs, in linked folders too. A family counts as
// monospaced if any face is.
func scan(dirs []string) []api.Font {
	families := map[string]*api.Font{}
	seen := map[string]bool{} // files and folders, by their real path: links may go in circles
	var walk func(dir string)
	walk = func(dir string) {
		root, err := filepath.EvalSymlinks(dir)
		if err != nil {
			return
		}
		_ = filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil // unreadable entry: skip it, keep scanning
			}
			if d.Type()&fs.ModeSymlink != 0 {
				if info, err := os.Stat(path); err == nil && info.IsDir() {
					walk(path) // WalkDir doesn't follow links
					return nil
				}
			}
			if d.IsDir() {
				if seen[path] {
					return fs.SkipDir
				}
				seen[path] = true
				return nil
			}
			if !fontExts[strings.ToLower(filepath.Ext(path))] {
				return nil
			}
			if real, err := filepath.EvalSymlinks(path); err == nil {
				if seen[real] {
					return nil
				}
				seen[real] = true
			}
			for _, f := range readFile(path) {
				// Names starting with "." are hidden: not meant to be picked.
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
	for _, dir := range dirs {
		walk(dir)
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
