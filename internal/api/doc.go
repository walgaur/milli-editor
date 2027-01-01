// Package api is the contract between Milli's server and its page: the JSON bodies of the
// HTTP API under /api/v1 and the events of the page's event stream (GET /events). The page
// mirrors these types by hand in web/src/api/types.ts, so a change here needs the same
// change there.
//
// Settings (settings.go) and State (state.go) are also the format of files on disk:
// ~/.config/milli/settings.toml and ~/.local/state/milli/state.toml are these structs
// written as TOML (a folder's part of State in a file of its own), and their `comment` tags become the comments in those files. Changing a field's name or
// meaning changes the files users have on disk.
//
// The package holds data only: no logic and no imports.
package api
