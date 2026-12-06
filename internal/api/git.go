package api

// GitStatus is the open folder's changes since the last commit (GET /git/status, and the
// "git" page event).
type GitStatus struct {
	// Repo is true when the open folder is in a git repository (and changes are shown).
	Repo bool `json:"repo"`
	// Files maps changed paths (relative to the open folder, "/"-separated) to a code:
	// "M" modified, "A" added, "D" deleted, "R" renamed, "U" untracked (new, not in git),
	// "C" conflicted. A folder that's new as a whole is listed with a trailing "/".
	Files map[string]string `json:"files"`
}

// GitOriginal is a file as it is in the last commit (GET /git/original).
type GitOriginal struct {
	// Exists is false for a file that isn't in the last commit (new).
	Exists   bool   `json:"exists"`
	Content  string `json:"content"`
	Binary   bool   `json:"binary"`
	TooLarge bool   `json:"tooLarge"`
}
