package server

import (
	"net/http"
	"strings"

	"milli/internal/api"
)

const apiPrefix = api.Prefix

// routes builds the handler: the API under /api/v1 (the signed-in session required;
// changes only from the page with the editor), signing in, and the page itself everywhere
// else.
func (s *Server) routes() http.Handler {
	h := &handlers{cfg: s.cfg, runCtx: s.runCtx}
	h.pages = newPageHub(pageGrace, h.pageLeft) // a page gone: its runs stop

	mux := http.NewServeMux()
	route := func(pattern string, handler http.HandlerFunc) {
		method, path, _ := strings.Cut(pattern, " ")
		mux.HandleFunc(method+" "+apiPrefix+path, handler)
	}

	// About, languages, fonts, settings and what Milli remembers (handlers_settings.go).
	route("GET /about", answer(h.about))
	route("GET /languages", answer(h.languages))
	route("GET /fonts", answer(h.fonts))
	route("GET /settings", answer(h.getSettings))
	route("PUT /settings", withBody(maxSmallBody, h.putSettings))
	route("GET /state", answer(h.getState))
	route("PATCH /state", withBody(maxSmallBody, h.patchState))

	// Runs (handlers_run.go).
	route("POST /run/start", withBody(maxRunBody, h.runStart))
	route("POST /run/{id}/stdin", withBody(maxSmallBody, h.runStdin))
	route("POST /run/{id}/stop", h.runStop)
	route("GET /runs", h.runs)

	// The page's event stream and the editor lease (handlers_pages.go).
	route("GET /events", h.pageEvents)
	route("POST /pages/{client}/close", h.pageClose)
	route("POST /pages/{client}/claim", h.pageClaim)
	route("POST /pages/{client}/handoff", h.pageHandoff)
	route("POST /pages/{client}/handoffs", h.pageHandoffs)
	route("POST /pages/{client}/system", withBody(maxSmallBody, h.pageSystem))

	// The open folder, its files and test cases (handlers_workspace.go).
	route("GET /workspace", answer(h.getWorkspace))
	route("PUT /workspace", withBody(maxSmallBody, h.putWorkspace))
	route("POST /workspace/move", withBody(maxSmallBody, h.moveWorkspace))
	route("GET /browse", answer(h.browse))
	route("POST /browse/folder", withBody(maxSmallBody, h.makeFolder))
	route("GET /fs/tree", answer(h.tree))
	route("GET /fs/files", answer(h.listFiles))
	route("GET /fs/file", answer(h.readFile))
	route("PUT /fs/file", withBody(maxLargeBody, h.saveFile))
	route("POST /fs/file", withBody(maxSmallBody, h.createFile))
	route("POST /fs/dir", withBody(maxSmallBody, h.createDir))
	route("POST /fs/rename", withBody(maxSmallBody, h.rename))
	route("POST /fs/duplicate", withBody(maxSmallBody, h.duplicate))
	route("DELETE /fs/entry", h.deleteEntry)
	route("POST /fs/reveal", withBody(maxSmallBody, h.reveal))
	route("GET /cases", answer(h.getCases))
	route("PUT /cases", withBody(maxRunBody, h.putCases))
	route("DELETE /cases", h.deleteCases)
	route("GET /cases/orphans", answer(h.orphanCases))
	route("POST /cases/attach", withBody(maxSmallBody, h.attachCases))

	// Git (handlers_git.go) and terminals (handlers_terminal.go).
	route("GET /git/status", h.gitStatus)
	route("GET /git/original", h.gitOriginal)
	route("GET /terminals", h.terminals)
	route("POST /terminals", h.newTerminal)
	route("DELETE /terminals/{id}", h.closeTerminal)
	route("GET /terminals/{id}/connect", h.connectTerminal)

	// Anything else under /api/ (every method) answers here, in JSON like every API error:
	// a path that exists with other methods is a 405, any other a 404.
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		if allowed := allowedMethods(mux, r); len(allowed) > 0 {
			w.Header().Set("Allow", strings.Join(allowed, ", "))
			writeError(w, http.StatusMethodNotAllowed, api.CodeMethod,
				r.Method+" isn't allowed here; use "+strings.Join(allowed, " or "))
			return
		}
		writeError(w, http.StatusNotFound, api.CodeNotFound, "no such endpoint")
	})

	root := http.NewServeMux()
	// Signing in works without a session (handlers_session.go).
	root.HandleFunc("GET "+apiPrefix+"/session", s.sessionStatus)
	root.HandleFunc("POST "+apiPrefix+"/session", s.signIn)
	root.HandleFunc("POST "+apiPrefix+"/session/takeover", s.takeOver)
	root.HandleFunc("DELETE "+apiPrefix+"/session", s.logOut)
	root.HandleFunc("POST "+apiPrefix+"/session/active", s.sessionActive)
	root.Handle("/api/", s.requireAuth(h.requireEditor(mux)))
	root.Handle("/", s.cfg.WebUI)

	// Every request: without a password, only this machine's user who runs Milli gets in
	// from this machine, and the Host can't be another site's name (DNS rebinding); a
	// cross-origin request is refused; browsers get the security headers.
	return s.securityHeaders(s.onlyMe(s.checkHost(s.checkOrigin(root))))
}

// allowedMethods lists the methods that have a route for r's path (GET brings HEAD).
func allowedMethods(mux *http.ServeMux, r *http.Request) []string {
	var allowed []string
	for _, m := range []string{http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete} {
		probe := *r
		probe.Method = m
		if _, pattern := mux.Handler(&probe); pattern != "" && pattern != "/api/" {
			allowed = append(allowed, m)
			if m == http.MethodGet {
				allowed = append(allowed, http.MethodHead)
			}
		}
	}
	return allowed
}
