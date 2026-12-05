package server

import (
	"errors"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/coder/websocket"

	"milli/internal/api"
	"milli/internal/terminal"
)

// remote reports whether milli can be reached from other machines.
func (h *handlers) remote() bool { return !IsLocal(h.cfg.Host) || h.cfg.PublicURL != nil }

// terminalSettings returns the terminal settings, or why terminals can't be used.
func (h *handlers) terminalSettings() (api.TerminalSettings, string) {
	if h.cfg.Terminals == nil {
		return api.TerminalSettings{}, "Terminals aren't available here."
	}
	st, err := h.cfg.Settings.Settings()
	if err != nil {
		return api.TerminalSettings{}, err.Error()
	}
	switch {
	case !st.Terminal.Enabled:
		return st.Terminal, "The terminal is turned off (Settings → Terminal)."
	case h.remote() && !st.Terminal.AllowRemote:
		return st.Terminal, "Milli can be reached from other machines, so the terminal is off until you allow it in Settings → Terminal."
	}
	return st.Terminal, ""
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
	if err := decode(w, r, 8<<10, &req); err != nil {
		writeErr(w, err)
		return
	}
	shell, err := shellCommand(ts.Shell)
	if err != nil {
		writeErr(w, badRequest(err))
		return
	}
	s, err := h.cfg.Terminals.Start(terminal.Spec{
		Shell: shell,
		Dir:   h.terminalDir(req.Cwd),
		Env:   terminalEnv(os.Environ()),
		Cols:  req.Cols,
		Rows:  req.Rows,
	})
	if errors.Is(err, terminal.ErrTooMany) {
		writeError(w, http.StatusConflict, api.CodeConflict, err.Error())
		return
	}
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
	// checkOrigin has already checked the Origin (it allows the public URL, which the
	// library's own check doesn't know about).
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		return // Accept has answered
	}
	s.Serve(r.Context(), conn, client)
}

// terminalDir is where a new shell starts: cwd if it's a folder (absolute, or relative
// to the open folder), else the open folder.
func (h *handlers) terminalDir(cwd string) string {
	root := ""
	if h.cfg.Workspace != nil {
		root = h.cfg.Workspace.Root()
	}
	if cwd != "" {
		dir := cwd
		if !filepath.IsAbs(dir) && root != "" {
			dir = filepath.Join(root, dir)
		}
		if info, err := os.Stat(dir); err == nil && info.IsDir() {
			return filepath.Clean(dir)
		}
	}
	if root != "" {
		return root
	}
	home, _ := os.UserHomeDir()
	return home
}

// shellCommand is the shell to run: the setting (a program and its arguments), else
// $SHELL, else bash or sh.
func shellCommand(setting string) ([]string, error) {
	if args := strings.Fields(setting); len(args) > 0 {
		path, err := exec.LookPath(args[0])
		if err != nil {
			return nil, errors.New("shell " + args[0] + " not found (Settings → Terminal)")
		}
		return append([]string{path}, args[1:]...), nil
	}
	for _, sh := range []string{os.Getenv("SHELL"), "/bin/bash", "/bin/sh"} {
		if sh == "" {
			continue
		}
		if path, err := exec.LookPath(sh); err == nil {
			return []string{path}, nil
		}
	}
	return nil, errors.New("no shell found: set one in Settings → Terminal")
}

// terminalEnv is milli's environment for a shell, saying what kind of terminal it's in.
func terminalEnv(env []string) []string {
	set := map[string]string{"TERM": "xterm-256color", "COLORTERM": "truecolor", "TERM_PROGRAM": "milli"}
	out := make([]string, 0, len(env)+len(set))
	for _, kv := range env {
		name, _, _ := strings.Cut(kv, "=")
		if _, ours := set[name]; ours || name == "TERM_PROGRAM_VERSION" || name == "COLUMNS" || name == "LINES" {
			continue
		}
		out = append(out, kv)
	}
	for k, v := range set {
		out = append(out, k+"="+v)
	}
	return out
}
