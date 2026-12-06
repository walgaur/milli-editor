package api

// TerminalInfo describes a running terminal (GET /terminals).
type TerminalInfo struct {
	ID string `json:"id"`
	// Title is what runs in it now ("zsh", "vim"); Cwd its shell's folder.
	Title string `json:"title"`
	Cwd   string `json:"cwd"`
}

// TerminalList is GET /terminals: the running terminals, and whether they can be used.
type TerminalList struct {
	Terminals []TerminalInfo `json:"terminals"`
	// Disabled says why terminals can't be used ("" = they can).
	Disabled string `json:"disabled"`
}

// NewTerminalRequest is the body of POST /terminals.
type NewTerminalRequest struct {
	// Cwd is where the shell starts: absolute, or relative to the open folder ("" = the
	// open folder). A folder that doesn't exist falls back to the open folder.
	Cwd  string `json:"cwd"`
	Cols int    `json:"cols"`
	Rows int    `json:"rows"`
}
