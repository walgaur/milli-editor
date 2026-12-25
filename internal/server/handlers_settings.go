package server

import (
	"net/http"

	"milli/internal/api"
)

// about says what this Milli is: its version and build, who made it, where to find it. The
// page also compares the version after a reconnect, to offer a reload after an update.
func (s *Server) about(*http.Request) (api.About, error) {
	return s.cfg.About, nil
}

func (s *Server) diagnostics(r *http.Request) (api.Diagnostics, error) {
	if s.cfg.Diagnostics == nil {
		return api.Diagnostics{Text: "Milli " + s.cfg.About.Version + "\n"}, nil
	}
	return api.Diagnostics{Text: s.cfg.Diagnostics(r.Context())}, nil
}

// languages lists the languages with their compilers or interpreters; ?refresh=1 looks
// for them again (the refresh button by the version).
func (s *Server) languages(r *http.Request) ([]api.Language, error) {
	if r.URL.Query().Get("refresh") == "1" {
		s.cfg.Languages.Refresh()
	}
	return s.cfg.Languages.List(r.Context()), nil
}

// fonts lists the installed fonts; ?refresh=1 looks for them again.
func (s *Server) fonts(r *http.Request) (api.FontList, error) {
	return api.FontList{Fonts: s.cfg.Fonts.List(r.URL.Query().Get("refresh") == "1")}, nil
}

func (s *Server) getSettings(*http.Request) (api.Settings, error) { return s.cfg.Settings.Settings() }

// putSettings saves the settings (a conflict if settings.toml changed since the page read
// it) and applies what takes effect at once.
func (s *Server) putSettings(_ *http.Request, in api.Settings) (int, any, error) {
	before, beforeErr := s.cfg.Settings.Settings()
	saved, err := s.cfg.Settings.SaveSettings(in)
	if err != nil {
		return 0, nil, err
	}
	if s.cfg.Git != nil {
		s.cfg.Git.Touch() // git changes may have been turned on or off
	}
	// Turning the terminal off, or its use in browsers on other machines, ends the
	// terminals that are open (one may be in use from another machine). Any other change
	// leaves them alone, whoever saves it.
	if s.cfg.Terminals != nil && beforeErr == nil && terminalsTurnedOff(before.Terminal, saved.Terminal) {
		s.cfg.Terminals.CloseAll()
	}
	return http.StatusOK, saved, nil
}

// terminalsTurnedOff reports whether a settings change turned the terminal, or its use from
// other machines, off.
func terminalsTurnedOff(before, after api.TerminalSettings) bool {
	return before.Enabled && !after.Enabled || before.AllowRemote && !after.AllowRemote
}

func (s *Server) getState(*http.Request) (api.State, error) { return s.cfg.Settings.State() }

func (s *Server) patchState(_ *http.Request, in api.StatePatch) (int, any, error) {
	st, err := s.cfg.Settings.PatchState(in)
	return http.StatusOK, st, err
}

func (s *Server) getStdin(r *http.Request) (api.StdinTexts, error) {
	return api.StdinTexts{Texts: s.cfg.Settings.Stdin(r.URL.Query().Get("folder"))}, nil
}

func (s *Server) putStdin(_ *http.Request, in api.SaveStdin) (int, any, error) {
	return http.StatusNoContent, nil, s.cfg.Settings.SetStdin(in)
}
