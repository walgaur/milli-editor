package api

// Prefix starts every API path: GET /languages is GET /api/v1/languages.
const Prefix = "/api/v1"

// TokenCookie is the cookie that carries the access token on every request: the server
// sets it when a link with ?token= is opened, and the tray sends it too.
const TokenCookie = "milli_token"

// PageHeader carries the editor page's client id on API requests, so changes from a page
// that doesn't have the editor (Milli is open in one place at a time) can be refused.
const PageHeader = "X-Milli-Page"

// ClaimRequest is the body of POST /pages/{client}/claim: the page asks for the editor
// (Milli is open in one place at a time). Takeover takes it from the page that has it.
type ClaimRequest struct {
	Takeover bool `json:"takeover"`
}
