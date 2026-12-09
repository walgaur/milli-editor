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
