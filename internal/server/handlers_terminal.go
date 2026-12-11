package server

import (
	"net/http"
	"os"
	"strings"

	"github.com/coder/websocket"

	"milli/internal/address"
	"milli/internal/api"
	"milli/internal/terminal"
)

// remote reports whether milli can be reached from other machines: it listens beyond this
// machine, has a public URL, or is in public mode (behind a reverse proxy).
func (h *handlers) remote() bool {
	return !address.IsLocal(h.cfg.Host) || h.cfg.PublicURL != nil || h.cfg.Auth != nil
}

// terminalSettings returns the terminal settings, or why terminals can't be used.
func (h *handlers) terminalSettings() (api.TerminalSettings, string) {
	if h.cfg.Terminals == nil {
		return api.TerminalSettings{}, "Terminals aren't available here."
	}
	st, err := h.cfg.Settings.Settings()
	if err != nil {
		return api.TerminalSettings{}, err.Error()
	}
	return st.Terminal, h.terminalOff(st.Terminal)
}

// terminalOff says why terminals with these settings can't be used ("" = they can).
func (h *handlers) terminalOff(t api.TerminalSettings) string {
	switch {
	case !t.Enabled:
		return "The terminal is turned off (Settings → Terminal)."
	case h.remote() && !t.AllowRemote:
		return "Milli can be reached from other machines, so the terminal is off until you allow it in Settings → Terminal."
	}
	return ""
}

func (h *handlers) terminals(w http.ResponseWriter, _ *http.Request) {
	_, disabled := h.terminalSettings()
	list := api.TerminalList{Terminals: []api.TerminalInfo{}, Disabled: disabled}
	if h.cfg.Terminals != nil && disabled == "" {
		list.Terminals = h.cfg.Terminals.List()
	}
	writeJSON(w, http.StatusOK, list)
}

func (h *handlers) newTerminal(w http.ResponseWriter, r *http.Request) {
	ts, disabled := h.terminalSettings()
	if disabled != "" {
		writeError(w, http.StatusForbidden, api.CodeForbidden, disabled)
		return
	}
	var req api.NewTerminalRequest
	if err := decode(w, r, maxSmallBody, &req); err != nil {
		writeErr(w, err)
		return
	}
	shell, err := terminal.Shell(ts.Shell)
	if err != nil {
		writeErr(w, badRequest(err))
		return
	}
	s, err := h.cfg.Terminals.Start(terminal.Spec{
		Shell: shell,
		Dir:   terminal.Dir(req.Cwd, h.root()),
		Env:   terminal.Env(os.Environ()),
		Cols:  req.Cols,
		Rows:  req.Rows,
	})
	if err != nil {
		writeErr(w, err)
		return
	}
	title, cwd := s.Info()
	writeJSON(w, http.StatusOK, api.TerminalInfo{ID: s.ID, Title: title, Cwd: cwd})
}

func (h *handlers) closeTerminal(w http.ResponseWriter, r *http.Request) {
	if h.cfg.Terminals == nil || !h.cfg.Terminals.Close(r.PathValue("id")) {
		writeError(w, http.StatusNotFound, api.CodeNotFound, "no such terminal")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// connectTerminal connects the page with the editor to a terminal over a WebSocket.
// Browsers can't add headers to a WebSocket, so the page says who it is in ?page=.
func (h *handlers) connectTerminal(w http.ResponseWriter, r *http.Request) {
	if _, disabled := h.terminalSettings(); disabled != "" {
		writeError(w, http.StatusForbidden, api.CodeForbidden, disabled)
		return
	}
	client := r.URL.Query().Get("page")
	if client == "" || !h.pages.mayWrite(client) {
		writeError(w, http.StatusConflict, api.CodeOpenElsewhere, openElsewhere)
		return
	}
	s, ok := h.cfg.Terminals.Get(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, api.CodeNotFound, "no such terminal")
		return
	}
	// The library would refuse a request that isn't a WebSocket handshake in plain text.
	if !isWebSocket(r) {
		w.Header().Set("Upgrade", "websocket")
		writeError(w, http.StatusUpgradeRequired, api.CodeUpgrade, "connect to a terminal with a WebSocket")
		return
	}
	// checkOrigin has already checked the Origin (it allows the public URL, which the
	// library's own check doesn't know about).
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		return // Accept has answered
	}
	s.Serve(r.Context(), conn, client)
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
func (h *handlers) root() string {
	if h.cfg.Workspace == nil {
		return ""
	}
	return h.cfg.Workspace.Root()
}
