package api

// Workspace is returned by GET/PUT /workspace.
type Workspace struct {
	Root string `json:"root"` // absolute path of the open folder
	Name string `json:"name"` // base name of the root, for display
	Sep  string `json:"sep"`  // path separator, always "/" (Milli runs on Linux)
	// Temporary: no folder is chosen; files live in a private temporary folder that is
	// deleted when milli stops.
	Temporary bool `json:"temporary"`
	// Prompt: milli started without a folder (none was opened before, or it is gone) and
	// the user hasn't chosen yet; the UI asks where to save files.
	Prompt bool `json:"prompt"`
	// Missing is the last opened folder when it couldn't be found at startup ("" otherwise).
	Missing string `json:"missing"`
	// Home is the user's home folder, to show paths as "~/...".
	Home string `json:"home"`
	// Recent lists recently opened folders that still exist, most recent first (not the open one).
	Recent []string `json:"recent"`
}

// OpenWorkspaceRequest is the body of PUT /workspace: open a folder (Path, absolute) or
// switch to temporary files (Temporary, with no Path).
type OpenWorkspaceRequest struct {
	Path      string `json:"path,omitempty"`
	Temporary bool   `json:"temporary,omitempty"`
}

// MoveWorkspaceRequest is the body of POST /workspace/move: move the temporary files into
// a folder (absolute Path) and open it. Files that exist there are only replaced with
// Overwrite; otherwise the request fails with already_exists and ErrorDetail.Paths.
type MoveWorkspaceRequest struct {
	Path      string `json:"path"`
	Overwrite bool   `json:"overwrite,omitempty"`
}

// MakeFolderRequest is the body of POST /browse/folder (the folder picker's New Folder).
type MakeFolderRequest struct {
	Parent string `json:"parent"` // absolute
	Name   string `json:"name"`
}

// MakeFolderResult is returned by POST /browse/folder.
type MakeFolderResult struct {
	Path string `json:"path"` // absolute
}

// RevealRequest is the body of POST /fs/reveal: show a workspace path ("" = the folder)
// in the OS file manager.
type RevealRequest struct {
	Path string `json:"path"`
}

// BrowseResult is returned by GET /browse?path= (absolute path; "" = home dir).
type BrowseResult struct {
	Path    string        `json:"path"`   // absolute, cleaned
	Parent  string        `json:"parent"` // absolute; "" at a filesystem root
	Entries []BrowseEntry `json:"entries"`
}

// BrowseEntry is a directory in a BrowseResult.
type BrowseEntry struct {
	Name string `json:"name"`
	Path string `json:"path"` // absolute
}

// FileList is the response of GET /fs/files: every file in the open folder, for quick open.
type FileList struct {
	Files     []string `json:"files"`     // workspace-relative, "/"-separated, sorted
	Truncated bool     `json:"truncated"` // the folder is too big to list fully
}

// TreeResult is returned by GET /fs/tree?path= (relative; "" = root). One level only.
type TreeResult struct {
	Path    string      `json:"path"`
	Entries []TreeEntry `json:"entries"` // directories first, then files; each group sorted by name
}

// TreeEntry is a file or directory in a TreeResult.
type TreeEntry struct {
	Name string    `json:"name"`
	Path string    `json:"path"` // relative to the root, always "/"-separated
	Type EntryType `json:"type"`
}

// EntryType says whether an entry is a file or a folder.
type EntryType string

// Entry types.
const (
	EntryFile EntryType = "file"
	EntryDir  EntryType = "dir"
)

// FileContent is returned by GET /fs/file?path=.
type FileContent struct {
	Path    string `json:"path"`
	Content string `json:"content"`
	Version string `json:"version"`
}

// NoFile, as a save's BaseVersion, says there was no file: one that's there is a conflict.
const NoFile = "none"

// SaveFileRequest is the body of PUT /fs/file. BaseVersion is the version the edits were
// made on (or NoFile); empty skips the conflict check.
type SaveFileRequest struct {
	Path        string `json:"path"`
	Content     string `json:"content"`
	BaseVersion string `json:"baseVersion"`
}

// FileVersion is returned by PUT /fs/file and POST /fs/file.
type FileVersion struct {
	Path    string `json:"path"`
	Version string `json:"version"`
}

// PathRequest is the body of POST /fs/file and POST /fs/dir.
type PathRequest struct {
	Path string `json:"path"`
}

// DuplicateRequest is the body of POST /fs/duplicate.
type DuplicateRequest struct {
	Path string `json:"path"`
}

// DuplicateResult is returned by POST /fs/duplicate.
type DuplicateResult struct {
	Path string `json:"path"` // the copy's
}

// RenameRequest is the body of POST /fs/rename.
type RenameRequest struct {
	From string `json:"from"`
	To   string `json:"to"`
}

// FSEventType is what happened to a file, sent as "fs" events on GET /events.
type FSEventType string

// Kinds of file change.
const (
	EventCreated FSEventType = "created"
	EventChanged FSEventType = "changed"
	EventDeleted FSEventType = "deleted"
	// EventResync says changes were missed (many files changed at once, faster than the
	// page read them): the page lists its folders and checks its open files again.
	EventResync FSEventType = "resync"
)

// FSEvent is one change in the open folder. Path is relative and "/"-separated. A rename
// arrives as "deleted" for the old path and "created" for the new one (the file watcher
// can't pair them reliably).
type FSEvent struct {
	Type FSEventType `json:"type"`
	Path string      `json:"path"`
}
