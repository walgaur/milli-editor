package api

// About is what Milli is, who made it and how this copy was built: GET /about, `milli about`
// and Settings → General.
type About struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Version     string `json:"version"` // "v0.0.4", or "dev"
	// Commit and Date: the source it was built from (a short commit id, and its date as
	// YYYY-MM-DD); "" when not known.
	Commit string `json:"commit"`
	Date   string `json:"date"`
	// BuiltBy: "GitHub release", "Fedora COPR" or "From source".
	BuiltBy  string `json:"builtBy"`
	License  string `json:"license"`
	Author   string `json:"author"`
	Homepage string `json:"homepage"`
	Issues   string `json:"issues"`
}

// Diagnostics is GET /diagnostics: what Copy diagnostics (About) puts on the clipboard for a
// bug report: the build, the system, the languages found, the latest warnings and errors.
type Diagnostics struct {
	Text string `json:"text"`
}

// BuildLine says how this copy was built: "Fedora COPR, from commit 1a2b3c4 (2026-12-09)".
func (a About) BuildLine() string {
	s := a.BuiltBy
	if a.Commit != "" {
		s += ", from commit " + a.Commit
	}
	if a.Date != "" {
		s += " (" + a.Date + ")"
	}
	return s
}
