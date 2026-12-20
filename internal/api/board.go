package api

// MaxBoardBytes is the largest drawing board Milli reads or saves (pictures pasted on it
// are kept inside it).
const MaxBoardBytes = 12 << 20

// Board is the open folder's drawing board, .milli/board.excalidraw: GET /board.
type Board struct {
	// Content is the file as it is, an Excalidraw scene in JSON ("" when there's none yet).
	Content string `json:"content"`
	// Version identifies the content ("" when there's no file); PUT /board sends it back.
	Version string `json:"version"`
	// Folder is the open folder it's in (absolute); PUT /board sends it back.
	Folder string `json:"folder"`
}

// SaveBoard is the body of PUT /board.
type SaveBoard struct {
	Content string `json:"content"`
	// BaseVersion is the version the page read or last saved ("" when there was no file):
	// a board changed on disk since then (a git pull, say) isn't overwritten (409).
	BaseVersion string `json:"baseVersion"`
	// Folder is the folder the board was read from: after switching to another folder,
	// a save still waiting is refused (409) rather than written into the new one.
	Folder string `json:"folder"`
}

// BoardVersion answers PUT /board.
type BoardVersion struct {
	Version string `json:"version"`
}
