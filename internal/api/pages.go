package api

// Prefix starts every API path: GET /languages is GET /api/v1/languages.
const Prefix = "/api/v1"

// TokenCookie carries the access token (the token file) on the tray's requests from this
// machine: listing the programs running and stopping one. Browsers sign in instead.
const TokenCookie = "milli_token"

// PageHeader carries the editor page's client id on API requests, so changes from a page
// that doesn't have the editor (Milli is open in one place at a time) can be refused.
const PageHeader = "X-Milli-Page"

// ClaimRequest is the body of POST /pages/{client}/claim: the page asks for the editor
// (Milli is open in one place at a time). Takeover takes it from the page that has it.
type ClaimRequest struct {
	Takeover bool `json:"takeover"`
}

// PageSystemRequest is the body of POST /pages/{client}/system: the page's event stream
// carries system usage (On) or not, switched without reopening it (a page hidden in the
// background doesn't need it).
type PageSystemRequest struct {
	On bool `json:"on"`
}
