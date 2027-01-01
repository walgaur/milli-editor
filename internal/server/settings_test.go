package server

import (
	"encoding/json"
	"net/http"
	"path/filepath"
	"testing"

	"milli/internal/api"
)

func TestFontsAPI(t *testing.T) {
	s, _ := newTestServer(t)
	rec := do(t, s, req{method: "GET", path: "/api/v1/fonts"})
	var list api.FontList
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil || len(list.Fonts) != 2 || !list.Fonts[0].Monospace {
		t.Fatalf("fonts: %d %s", rec.Code, rec.Body)
	}
	if rec := do(t, s, req{method: "GET", path: "/api/v1/fonts", noCookie: true}); rec.Code != http.StatusUnauthorized {
		t.Fatalf("fonts without cookie: %d", rec.Code)
	}
}

func TestSettingsStateWorkspaceAPI(t *testing.T) {
	s, root := newTestServer(t)

	rec := do(t, s, req{method: "GET", path: "/api/v1/settings"})
	var st api.Settings
	if err := json.Unmarshal(rec.Body.Bytes(), &st); err != nil || st.Editor.FontSize != 14 {
		t.Fatalf("settings: %s", rec.Body)
	}
	st.Editor.FontSize = 99
	b, _ := json.Marshal(st)
	if rec = do(t, s, req{method: "PUT", path: "/api/v1/settings", body: string(b)}); rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid settings accepted: %d", rec.Code)
	}
	st.Editor.FontSize = 18
	b, _ = json.Marshal(st)
	if rec = do(t, s, req{method: "PUT", path: "/api/v1/settings", body: string(b)}); rec.Code != http.StatusOK {
		t.Fatalf("valid settings rejected: %d %s", rec.Code, rec.Body)
	}
	if rec = do(t, s, req{method: "PUT", path: "/api/v1/settings", body: `{"bogus":1}`}); rec.Code != http.StatusBadRequest {
		t.Fatalf("unknown field accepted: %d", rec.Code)
	}

	rec = do(t, s, req{method: "PATCH", path: "/api/v1/state", body: `{"explorerWidth":321,"languageOverrides":{"/x/a.c":"cpp"}}`})
	if rec.Code != http.StatusNoContent || rec.Body.Len() != 0 {
		t.Fatalf("a changed state is answered with %d %q", rec.Code, rec.Body)
	}
	rec = do(t, s, req{method: "GET", path: "/api/v1/state"})
	var state api.State
	if err := json.Unmarshal(rec.Body.Bytes(), &state); err != nil || state.ExplorerWidth != 321 || state.LanguageOverrides["/x/a.c"] != "cpp" {
		t.Fatalf("state: %s", rec.Body)
	}

	rec = do(t, s, req{method: "GET", path: "/api/v1/workspace"})
	var ws api.Workspace
	if err := json.Unmarshal(rec.Body.Bytes(), &ws); err != nil || ws.Root != root {
		t.Fatalf("workspace: %s", rec.Body)
	}
	other, _ := filepath.EvalSymlinks(t.TempDir())
	b, _ = json.Marshal(api.OpenWorkspaceRequest{Path: other})
	if rec = do(t, s, req{method: "PUT", path: "/api/v1/workspace", body: string(b)}); rec.Code != http.StatusOK {
		t.Fatalf("open folder: %d %s", rec.Code, rec.Body)
	}
	if rec = do(t, s, req{method: "PUT", path: "/api/v1/workspace", body: `{"path":"relative"}`}); rec.Code != http.StatusBadRequest {
		t.Fatalf("relative folder accepted: %d", rec.Code)
	}
}
