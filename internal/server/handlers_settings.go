package server

import (
	"context"
	"net/http"

	"milli/internal/api"
)

// handlers are the API's endpoints: each decodes the request, calls a service and answers.
type handlers struct {
	cfg    Config
	pages  *pageHub
	runCtx context.Context // runs started with POST /run/start; cancelled when Milli stops
}

// about says what this Milli is: its version and build, who made it, where to find it. The
// page also compares the version after a reconnect, to offer a reload after an update.
func (h *handlers) about(*http.Request) (api.About, error) {
	return h.cfg.About, nil
}

// languages lists the languages with their compilers or interpreters; ?refresh=1 looks
// for them again (the refresh button by the version).
func (h *handlers) languages(r *http.Request) ([]api.Language, error) {
	if r.URL.Query().Get("refresh") == "1" {
		h.cfg.Languages.Refresh()
	}
	return h.cfg.Languages.List(r.Context()), nil
}

// fonts lists the installed fonts; ?refresh=1 looks for them again.
func (h *handlers) fonts(r *http.Request) (api.FontList, error) {
	return api.FontList{Fonts: h.cfg.Fonts.List(r.URL.Query().Get("refresh") == "1")}, nil
}

func (h *handlers) getSettings(*http.Request) (api.Settings, error) { return h.cfg.Settings.Settings() }

// putSettings saves the settings (a conflict if settings.toml changed since the page read
// it) and applies what takes effect at once.
func (h *handlers) putSettings(r *http.Request, in api.Settings) (int, any, error) {
	saved, err := h.cfg.Settings.SaveSettings(in)
	if err != nil {
		return 0, nil, err
	}
	if h.cfg.Git != nil {
		h.cfg.Git.Touch() // git changes may have been turned on or off
	}
	// Turning the terminal off (or, from another machine, remote use) ends the terminals
	// that are open.
	if h.cfg.Terminals != nil && terminalOff(saved.Terminal, !fromThisMachine(r)) != "" {
		h.cfg.Terminals.CloseAll()
	}
	return http.StatusOK, saved, nil
}

func (h *handlers) getState(*http.Request) (api.State, error) { return h.cfg.Settings.State() }

func (h *handlers) patchState(_ *http.Request, in api.StatePatch) (int, any, error) {
	st, err := h.cfg.Settings.PatchState(in)
	return http.StatusOK, st, err
}
