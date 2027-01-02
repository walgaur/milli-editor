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

// TerminalTaken is the WebSocket close code when another page took the terminal over.
const TerminalTaken = 4001

// TerminalMessageType says what a terminal tells its page.
type TerminalMessageType string

// What a terminal tells its page.
const (
	TerminalSaysInfo TerminalMessageType = "info" // what runs in it, and where: Title, Cwd, Again
	TerminalSaysExit TerminalMessageType = "exit" // the shell ended: Code
)

// TerminalMessage is a text message from a terminal to its page, as JSON. (Binary messages
// are what the terminal prints; internal/terminal/ws.go describes the whole protocol.)
type TerminalMessage struct {
	Type  TerminalMessageType `json:"type"`
	Title string              `json:"title,omitempty"`
	Cwd   string              `json:"cwd,omitempty"` // the shell's folder
	// Again: a page was sent the recent output that follows before. This one doesn't answer
	// the questions programs asked in it once more.
	Again bool `json:"again,omitempty"`
	Code  int  `json:"code,omitempty"`
}

// TerminalRequestType says what a page asks of its terminal.
type TerminalRequestType string

// What a page asks of its terminal.
const (
	TerminalResize TerminalRequestType = "resize" // its new size: Cols, Rows
	TerminalAck    TerminalRequestType = "ack"    // it has shown that many more bytes: Bytes
)

// TerminalRequest is a text message from a page to its terminal, as JSON. (Binary messages
// are keystrokes.)
type TerminalRequest struct {
	Type  TerminalRequestType `json:"type"`
	Cols  int                 `json:"cols,omitempty"`
	Rows  int                 `json:"rows,omitempty"`
	Bytes int64               `json:"bytes,omitempty"`
}
