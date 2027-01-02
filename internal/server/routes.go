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
	s.pages = newPageHub(pageGrace, s.pageLeft) // a page gone: its runs stop

	mux := http.NewServeMux()
	route := func(pattern string, handler http.HandlerFunc) {
		method, path, _ := strings.Cut(pattern, " ")
		mux.HandleFunc(method+" "+apiPrefix+path, handler)
	}

	// About, languages, fonts, settings and what Milli remembers (handlers_settings.go).
	route("GET /about", answer(s.about))
	route("GET /diagnostics", answer(s.diagnostics))
	route("GET /languages", answer(s.languages))
	route("GET /fonts", answer(s.fonts))
	route("GET /settings", answer(s.getSettings))
	route("PUT /settings", withBody(maxSmallBody, s.putSettings))
	route("GET /state", answer(s.getState))
	route("PATCH /state", withBody(maxSmallBody, s.patchState))
	route("GET /stdin", answer(s.getStdin))
	route("PUT /stdin", withBody(maxSmallBody, s.putStdin))

	// Runs (handlers_run.go).
	route("POST /run/start", withBody(maxRunBody, s.runStart))
	route("POST /run/{id}/stdin", withBody(maxSmallBody, s.runStdin))
	route("POST /run/{id}/stop", s.runStop)
	route("GET /runs", answer(s.runs))

	// The page's event stream and the editor lease (handlers_pages.go).
	route("GET /events", s.pageEvents)
	route("POST /pages/{client}/close", s.pageClose)
	route("POST /pages/{client}/claim", withBody(maxSmallBody, s.pageClaim))
	route("POST /pages/{client}/handoff", s.pageHandoff)
	route("POST /pages/{client}/handoffs", answer(s.pageHandoffs))
	route("POST /pages/{client}/system", withBody(maxSmallBody, s.pageSystem))

	// The open folder, its files, test cases and drawing board (handlers_workspace.go).
	route("GET /workspace", answer(s.getWorkspace))
	route("PUT /workspace", withBody(maxSmallBody, s.putWorkspace))
	route("POST /workspace/move", withBody(maxSmallBody, s.moveWorkspace))
	route("GET /browse", answer(s.browse))
	route("POST /browse/folder", withBody(maxSmallBody, s.makeFolder))
	route("GET /fs/tree", answer(s.tree))
	route("GET /fs/files", answer(s.listFiles))
	route("GET /fs/file", s.readFile)
	route("PUT /fs/file", withBody(maxLargeBody, s.saveFile))
	route("POST /fs/file", withBody(maxSmallBody, s.createFile))
	route("POST /fs/dir", withBody(maxSmallBody, s.createDir))
	route("POST /fs/rename", withBody(maxSmallBody, s.rename))
	route("POST /fs/duplicate", withBody(maxSmallBody, s.duplicate))
	route("DELETE /fs/entry", s.deleteEntry)
	route("POST /fs/reveal", withBody(maxSmallBody, s.reveal))
	route("GET /cases", answer(s.getCases))
	route("PUT /cases", withBody(maxRunBody, s.putCases))
	route("DELETE /cases", s.deleteCases)
	route("GET /cases/orphans", answer(s.orphanCases))
	route("POST /cases/attach", withBody(maxSmallBody, s.attachCases))
	route("GET /board", answer(s.getBoard))
	route("PUT /board", withBody(maxLargeBody, s.putBoard))

	// Git (handlers_git.go) and terminals (handlers_terminal.go).
	route("GET /git/status", answer(s.gitStatus))
	route("GET /git/original", answer(s.gitOriginal))
	route("GET /terminals", answer(s.terminals))
	route("POST /terminals", withBody(maxSmallBody, s.newTerminal))
	route("DELETE /terminals/{id}", s.closeTerminal)
	route("GET /terminals/{id}/connect", s.connectTerminal)

	// Anything else under /api/ (every method) answers here, in JSON like every API error:
	// a path that exists with other methods is a 405, any other a 404.
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		if allowed := allowedMethods(mux, r); len(allowed) > 0 {
			w.Header().Set("Allow", strings.Join(allowed, ", "))
			writeError(w, http.StatusMethodNotAllowed, api.CodeMethodNotAllowed,
				r.Method+" isn't allowed here; use "+strings.Join(allowed, " or "))
			return
		}
		writeError(w, http.StatusNotFound, api.CodeNotFound, "no such endpoint")
	})

	root := http.NewServeMux()
	// Signing in works without a session (handlers_session.go).
	root.HandleFunc("GET "+apiPrefix+"/session", answer(s.sessionStatus))
	root.HandleFunc("POST "+apiPrefix+"/session", s.signIn)
	root.HandleFunc("POST "+apiPrefix+"/session/takeover", s.takeOver)
	root.HandleFunc("DELETE "+apiPrefix+"/session", s.logOut)
	root.HandleFunc("POST "+apiPrefix+"/session/active", s.sessionActive)
	root.Handle("/api/", s.requireAuth(s.requireEditor(mux)))
	root.Handle("/", s.cfg.WebUI)

	// Every request: its body has to arrive in time; without a password, only this machine's user who runs Milli gets in
	// from this machine, and the Host can't be another site's name (DNS rebinding); a
	// cross-origin request is refused; browsers get the security headers.
	return limitBodyTime(s.logRequests(s.securityHeaders(s.onlyMe(s.checkHost(s.checkOrigin(root))))))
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
