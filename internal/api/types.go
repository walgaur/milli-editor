// Package api defines the JSON request/response shapes of the /api/v1 contract.
// These types are shared by the HTTP handlers; the frontend mirrors them in web/src/api/types.ts.
package api

// APIVersion is the version of the HTTP contract.
const APIVersion = "v1"

// ErrorBody is the consistent error envelope: { "error": { "code", "message" } }.
type ErrorBody struct {
	Error ErrorDetail `json:"error"`
}

// ErrorDetail carries a machine-readable code and a human-readable message.
type ErrorDetail struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// Error codes used across the API.
const (
	CodeBadRequest   = "bad_request"
	CodeUnauthorized = "unauthorized"
	CodeForbidden    = "forbidden"
	CodeNotFound     = "not_found"
	CodeConflict     = "conflict"       // file changed on disk since baseVersion (409)
	CodeExists       = "already_exists" // create/rename target exists (409)
	CodeBinaryFile   = "binary_file"    // file is not text (422)
	CodeFileTooLarge = "file_too_large" // file exceeds 5 MB (422)
	CodeInvalidPath  = "invalid_path"   // absolute, "..", or escapes the root (400)
	CodeInternal     = "internal_error"
)

// Info is returned by GET /info.
type Info struct {
	Name       string `json:"name"`
	Version    string `json:"version"`
	APIVersion string `json:"apiVersion"`
	OS         string `json:"os"`
}

// Language is one entry of GET /languages.
type Language struct {
	ID           string   `json:"id"`
	Name         string   `json:"name"`
	Extensions   []string `json:"extensions"`
	MonacoID     string   `json:"monacoId"`
	Kind         string   `json:"kind"` // "compiled" | "interpreted"
	DefaultFlags string   `json:"defaultFlags"`
	Available    bool     `json:"available"`
	Version      string   `json:"version"` // first line of the version output; "" when unavailable
}

// Settings is the global settings document (GET/PUT /settings).
type Settings struct {
	Editor    EditorSettings              `json:"editor"`
	Languages map[string]LanguageSettings `json:"languages"`
	Limits    LimitSettings               `json:"limits"`
}

// EditorSettings configure the Monaco editor and the UI theme.
type EditorSettings struct {
	FontSize   int    `json:"fontSize"`   // 8–32
	Theme      string `json:"theme"`      // "light" | "dark"
	ColorTheme string `json:"colorTheme"` // "default" | "high-contrast"
	WordWrap   bool   `json:"wordWrap"`
	TabSize    int    `json:"tabSize"` // 2 | 4 | 8
	Engine     string `json:"engine"`  // "monaco" | "codemirror" | "ace" | "codejar"
}

// LanguageSettings hold per-language user settings.
type LanguageSettings struct {
	Flags string `json:"flags"`
}

// LimitSettings hold run limits.
type LimitSettings struct {
	MemoryLimitMB int `json:"memoryLimitMB"` // >= 16
	OutputLimitMB int `json:"outputLimitMB"` // >= 1
}

// State is UI/session state (GET /state).
type State struct {
	LastFolder string `json:"lastFolder"`
	// LanguageOverrides maps an absolute file path to a language id.
	LanguageOverrides map[string]string `json:"languageOverrides"`
	ExplorerWidth     int               `json:"explorerWidth"`
	IOPanelWidth      int               `json:"ioPanelWidth"`
	StdinHeight       int               `json:"stdinHeight"`
}

// StatePatch is the body of PATCH /state. Nil fields are left unchanged.
// In LanguageOverrides an empty string value removes that override (reset to auto).
type StatePatch struct {
	LanguageOverrides map[string]string `json:"languageOverrides,omitempty"`
	ExplorerWidth     *int              `json:"explorerWidth,omitempty"`
	IOPanelWidth      *int              `json:"ioPanelWidth,omitempty"`
	StdinHeight       *int              `json:"stdinHeight,omitempty"`
}

// RunRequest is the body of POST /run.
type RunRequest struct {
	FileName string `json:"fileName"` // base name only, e.g. "main.cpp"
	Language string `json:"language"` // language id; "" means detect from the extension
	Content  string `json:"content"`
	Stdin    string `json:"stdin"`
}

// Run statuses.
const (
	StatusSuccess             = "success"
	StatusCompileError        = "compile_error"
	StatusRuntimeError        = "runtime_error"
	StatusStopped             = "stopped"
	StatusMemoryLimitExceeded = "memory_limit_exceeded"
	StatusOutputLimitExceeded = "output_limit_exceeded"
	StatusToolchainMissing    = "toolchain_missing"
	StatusInvalidRequest      = "invalid_request"
	StatusInternalError       = "internal_error"
)

// RunResult is the response of POST /run (always HTTP 200 unless auth/transport fails).
type RunResult struct {
	Status        string `json:"status"`
	CompileOutput string `json:"compileOutput"`
	Stdout        string `json:"stdout"`
	Stderr        string `json:"stderr"`
	ExitCode      *int   `json:"exitCode"`
	CompileTimeMs *int64 `json:"compileTimeMs"`
	RunTimeMs     *int64 `json:"runTimeMs"`
	Truncated     bool   `json:"truncated"`
	Message       string `json:"message"`
}

// Workspace is returned by GET/PUT /workspace.
type Workspace struct {
	Root string `json:"root"` // absolute path of the open folder
	Name string `json:"name"` // base name of the root, for display
	Sep  string `json:"sep"`  // OS path separator ("/" or "\\"), for building absolute keys
}

// OpenWorkspaceRequest is the body of PUT /workspace.
type OpenWorkspaceRequest struct {
	Path string `json:"path"` // absolute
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

// TreeResult is returned by GET /fs/tree?path= (relative; "" = root). One level only.
type TreeResult struct {
	Path    string      `json:"path"`
	Entries []TreeEntry `json:"entries"` // directories first, then files; each group sorted by name
}

// TreeEntry is a file or directory in a TreeResult.
type TreeEntry struct {
	Name string `json:"name"`
	Path string `json:"path"` // relative to the root, always "/"-separated
	Type string `json:"type"` // "file" | "dir"
}

// FileContent is returned by GET /fs/file?path=.
type FileContent struct {
	Path    string `json:"path"`
	Content string `json:"content"`
	Version string `json:"version"`
}

// SaveFileRequest is the body of PUT /fs/file. Empty BaseVersion skips the conflict check.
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

// RenameRequest is the body of POST /fs/rename.
type RenameRequest struct {
	From string `json:"from"`
	To   string `json:"to"`
}

// Event types sent over GET /fs/events (SSE, each as `data: <json>\n\n`).
const (
	EventCreated = "created"
	EventChanged = "changed"
	EventDeleted = "deleted"
	EventRenamed = "renamed"
)

// FSEvent is one workspace change notification. Paths are relative and "/"-separated.
// A rename is delivered as "deleted" for the old path followed by "created" for the new one
// (fsnotify cannot pair them reliably); "renamed" is reserved for when both are known.
type FSEvent struct {
	Type    string `json:"type"`
	Path    string `json:"path"`
	OldPath string `json:"oldPath,omitempty"`
}
