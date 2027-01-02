package server

import (
	"net/http"
	"os"
	"strings"

	"github.com/coder/websocket"

	"milli/internal/api"
	"milli/internal/terminal"
)

// terminalSettings returns the terminal settings, or why terminals can't be used by the
// browser that sent r.
func (s *Server) terminalSettings(r *http.Request) (api.TerminalSettings, string) {
	if s.cfg.Terminals == nil {
		return api.TerminalSettings{}, "Terminals aren't available here."
	}
	st, err := s.cfg.Settings.Settings()
	if err != nil {
		return api.TerminalSettings{}, err.Error()
	}
	return st.Terminal, terminalOff(st.Terminal, !fromThisMachine(r))
}

// terminalOff says why terminals with these settings can't be used ("" = they can), in a
// browser on another machine (or through a reverse proxy) when remote.
func terminalOff(t api.TerminalSettings, remote bool) string {
	switch {
	case !t.Enabled:
		return "The terminal is turned off (Settings → Terminal)."
	case remote && !t.AllowRemote:
		return "This browser is on another machine, so the terminal is off until you allow it in Settings → Terminal."
	}
	return ""
}

func (s *Server) terminals(r *http.Request) (api.TerminalList, error) {
	_, disabled := s.terminalSettings(r)
	list := api.TerminalList{Terminals: []api.TerminalInfo{}, Disabled: disabled}
	if s.cfg.Terminals != nil && disabled == "" {
		list.Terminals = s.cfg.Terminals.List()
	}
	return list, nil
}

func (s *Server) newTerminal(r *http.Request, req api.NewTerminalRequest) (int, any, error) {
	ts, disabled := s.terminalSettings(r)
	if disabled != "" {
		return 0, nil, forbidden(disabled)
	}
	shell, err := terminal.Shell(ts.Shell)
	if err != nil {
		return 0, nil, badRequest(err)
	}
	term, err := s.cfg.Terminals.Start(terminal.Spec{
		Shell: shell,
		Dir:   terminal.Dir(req.Cwd, s.root()),
		Env:   terminal.Env(os.Environ()),
		Cols:  req.Cols,
		Rows:  req.Rows,
	})
	if err != nil {
		return 0, nil, err
	}
	title, cwd := term.Info()
	return http.StatusOK, api.TerminalInfo{ID: term.ID, Title: title, Cwd: cwd}, nil
}

func (s *Server) closeTerminal(w http.ResponseWriter, r *http.Request) {
	if s.cfg.Terminals == nil || !s.cfg.Terminals.Close(r.PathValue("id")) {
		writeError(w, http.StatusNotFound, api.CodeNotFound, "no such terminal")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// connectTerminal connects the page with the editor to a terminal over a WebSocket.
// Browsers can't add headers to a WebSocket, so the page says who it is in ?page=.
func (s *Server) connectTerminal(w http.ResponseWriter, r *http.Request) {
	if _, disabled := s.terminalSettings(r); disabled != "" {
		writeErr(w, forbidden(disabled))
		return
	}
	client := r.URL.Query().Get("page")
	if client == "" || !s.pages.mayWrite(client) {
		writeErr(w, errOpenElsewhere)
		return
	}
	term, ok := s.cfg.Terminals.Get(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, api.CodeNotFound, "no such terminal")
		return
	}
	// The library would refuse a request that isn't a WebSocket handshake in plain text.
	if !isWebSocket(r) {
		w.Header().Set("Upgrade", "websocket")
		writeError(w, http.StatusUpgradeRequired, api.CodeUpgradeRequired, "connect to a terminal with a WebSocket")
		return
	}
	// checkOrigin has already checked the Origin (it allows the public URL, which the
	// library's own check doesn't know about).
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		return // Accept has answered
	}
	why := term.Serve(r.Context(), conn, client)
	s.cfg.Log.Debug("terminal disconnected from its page", "id", term.ID, "why", why)
}

// isWebSocket reports whether r is a WebSocket handshake websocket.Accept takes (RFC 6455):
// "Connection: upgrade", "Upgrade: websocket", version 13 and a key.
func isWebSocket(r *http.Request) bool {
	hasToken := func(header, token string) bool {
		for _, v := range r.Header.Values(header) {
			for t := range strings.SplitSeq(v, ",") {
				if strings.EqualFold(strings.TrimSpace(t), token) {
					return true
				}
			}
		}
		return false
	}
	return hasToken("Connection", "upgrade") && hasToken("Upgrade", "websocket") &&
		r.Header.Get("Sec-WebSocket-Version") == "13" && r.Header.Get("Sec-WebSocket-Key") != ""
}

// root is the open folder ("" when there's no workspace).
func (s *Server) root() string {
	if s.cfg.Workspace == nil {
		return ""
	}
	return s.cfg.Workspace.Root()
}
