package server

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"milli/internal/api"
)

func TestFileOperationsAPI(t *testing.T) {
	s, root := newTestServer(t)
	jsonOK := func(r req, status int, out any) {
		t.Helper()
		rec := do(t, s, r)
		if rec.Code != status {
			t.Fatalf("%s %s: status %d, want %d; body %s", r.method, r.path, rec.Code, status, rec.Body)
		}
		if out != nil {
			if err := json.Unmarshal(rec.Body.Bytes(), out); err != nil {
				t.Fatal(err)
			}
		}
	}

	var created api.FileVersion
	jsonOK(req{method: "POST", path: "/api/v1/fs/file", body: `{"path":"main.c"}`}, 201, &created)
	jsonOK(req{method: "POST", path: "/api/v1/fs/dir", body: `{"path":"lib"}`}, 201, nil)

	var saved api.FileVersion
	body, _ := json.Marshal(api.SaveFileRequest{Path: "main.c", Content: "int main(){}", BaseVersion: created.Version})
	jsonOK(req{method: "PUT", path: "/api/v1/fs/file", body: string(body)}, 200, &saved)

	var file api.FileContent
	jsonOK(req{method: "GET", path: "/api/v1/fs/file?path=main.c"}, 200, &file)
	if file.Content != "int main(){}" || file.Version != saved.Version {
		t.Fatalf("file = %+v", file)
	}

	// Stale base version → 409 conflict.
	rec := do(t, s, req{method: "PUT", path: "/api/v1/fs/file", body: string(body)})
	if rec.Code != http.StatusConflict || errCode(t, rec) != api.CodeConflict {
		t.Fatalf("stale save: %d %s", rec.Code, rec.Body)
	}

	var tree api.TreeResult
	jsonOK(req{method: "GET", path: "/api/v1/fs/tree?path="}, 200, &tree)
	if len(tree.Entries) != 2 || tree.Entries[0].Path != "lib" {
		t.Fatalf("tree = %+v", tree)
	}

	jsonOK(req{method: "POST", path: "/api/v1/fs/rename", body: `{"from":"main.c","to":"lib/main.c"}`}, 200, nil)
	rec = do(t, s, req{method: "POST", path: "/api/v1/fs/file", body: `{"path":"lib/main.c"}`})
	if rec.Code != http.StatusConflict || errCode(t, rec) != api.CodeExists {
		t.Fatalf("duplicate create: %d %s", rec.Code, rec.Body)
	}

	// Path safety at the API level.
	for _, p := range []string{"../etc/passwd", "/etc/passwd", "lib/../../x"} {
		rec = do(t, s, req{method: "GET", path: "/api/v1/fs/file?path=" + p})
		if rec.Code != http.StatusBadRequest || errCode(t, rec) != api.CodeInvalidPath {
			t.Fatalf("path %q: %d %s", p, rec.Code, rec.Body)
		}
	}

	// Binary and missing files.
	if err := os.WriteFile(filepath.Join(root, "a.out"), []byte{0, 1, 2}, 0o644); err != nil {
		t.Fatal(err)
	}
	rec = do(t, s, req{method: "GET", path: "/api/v1/fs/file?path=a.out"})
	if rec.Code != http.StatusUnprocessableEntity || errCode(t, rec) != api.CodeBinaryFile {
		t.Fatalf("binary: %d %s", rec.Code, rec.Body)
	}
	rec = do(t, s, req{method: "GET", path: "/api/v1/fs/file?path=nope.c"})
	if rec.Code != http.StatusNotFound {
		t.Fatalf("missing: %d", rec.Code)
	}

	rec = do(t, s, req{method: "DELETE", path: "/api/v1/fs/entry?path=lib"})
	if rec.Code != http.StatusNoContent {
		t.Fatalf("delete: %d %s", rec.Code, rec.Body)
	}
	if _, err := os.Stat(filepath.Join(root, "lib")); !os.IsNotExist(err) {
		t.Fatal("lib not deleted")
	}
	rec = do(t, s, req{method: "DELETE", path: "/api/v1/fs/entry?path="})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("delete root: %d", rec.Code)
	}
}

func TestTemporaryWorkspaceAPI(t *testing.T) {
	tmp, _ := filepath.EvalSymlinks(t.TempDir())
	t.Setenv("TMPDIR", tmp)
	s, root := newTestServer(t)

	if rec := do(t, s, req{method: "PUT", path: "/api/v1/workspace", body: `{"path":"/x","temporary":true}`}); rec.Code != http.StatusBadRequest {
		t.Fatalf("path + temporary accepted: %d", rec.Code)
	}
	if rec := do(t, s, req{method: "POST", path: "/api/v1/workspace/move", body: `{"path":"` + root + `"}`}); rec.Code != http.StatusBadRequest {
		t.Fatalf("move while not temporary: %d %s", rec.Code, rec.Body)
	}
	rec := do(t, s, req{method: "PUT", path: "/api/v1/workspace", body: `{"temporary":true}`})
	var ws api.Workspace
	if err := json.Unmarshal(rec.Body.Bytes(), &ws); err != nil || !ws.Temporary || ws.Prompt || !strings.HasPrefix(ws.Root, tmp) {
		t.Fatalf("temporary workspace: %d %s", rec.Code, rec.Body)
	}
	if rec = do(t, s, req{method: "POST", path: "/api/v1/fs/file", body: `{"path":"main.c"}`}); rec.Code != http.StatusCreated && rec.Code != http.StatusOK {
		t.Fatalf("create in temporary: %d %s", rec.Code, rec.Body)
	}

	// Moving into the old folder, which has main.c already: conflict with the paths.
	if err := os.WriteFile(filepath.Join(root, "main.c"), []byte("mine"), 0o644); err != nil {
		t.Fatal(err)
	}
	rec = do(t, s, req{method: "POST", path: "/api/v1/workspace/move", body: `{"path":"` + root + `"}`})
	var body api.ErrorBody
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || rec.Code != http.StatusConflict ||
		body.Error.Code != api.CodeExists || strings.Join(body.Error.Paths, ",") != "main.c" {
		t.Fatalf("move conflict: %d %s", rec.Code, rec.Body)
	}
	rec = do(t, s, req{method: "POST", path: "/api/v1/workspace/move", body: `{"path":"` + root + `","overwrite":true}`})
	if err := json.Unmarshal(rec.Body.Bytes(), &ws); err != nil || rec.Code != http.StatusOK || ws.Temporary || ws.Root != root {
		t.Fatalf("move: %d %s", rec.Code, rec.Body)
	}
	if data, _ := os.ReadFile(filepath.Join(root, "main.c")); len(data) != 0 {
		t.Fatalf("main.c not replaced: %q", data)
	}

	if rec = do(t, s, req{method: "POST", path: "/api/v1/fs/reveal", body: `{"path":"../x"}`}); rec.Code != http.StatusBadRequest {
		t.Fatalf("reveal outside the folder: %d", rec.Code)
	}
}

func TestTestCasesAPI(t *testing.T) {
	s, root := newTestServer(t)
	if err := os.WriteFile(filepath.Join(root, "a.py"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	rec := do(t, s, req{method: "GET", path: "/api/v1/cases?path=a.py"})
	if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != `{"path":"a.py","cases":[],"version":"","file":".milli/tests/a.py.toml"}` {
		t.Fatalf("empty: %d %s", rec.Code, rec.Body)
	}
	body := `{"path":"a.py","cases":[{"id":"x1","input":"5\n","expected":"10\n"}],"version":""}`
	rec = do(t, s, req{method: "PUT", path: "/api/v1/cases", body: body})
	var saved api.SavedTestCases
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &saved) != nil || saved.Version == "" {
		t.Fatalf("put: %d %s", rec.Code, rec.Body)
	}
	// Kept in the folder; read back with ids by position.
	file := filepath.Join(root, ".milli", "tests", "a.py.toml")
	if data, _ := os.ReadFile(file); !strings.Contains(string(data), "input = '''\n5\n'''") {
		t.Fatalf("file: %s", data)
	}
	want := `{"path":"a.py","cases":[{"id":"1","input":"5\n","expected":"10\n"}],"version":"` + saved.Version + `","file":".milli/tests/a.py.toml"}`
	if rec = do(t, s, req{method: "GET", path: "/api/v1/cases?path=a.py"}); strings.TrimSpace(rec.Body.String()) != want {
		t.Fatalf("get: %s", rec.Body)
	}
	// From an old version: refused.
	rec = do(t, s, req{method: "PUT", path: "/api/v1/cases", body: `{"path":"a.py","cases":[{"id":"1","input":"6","expected":""}],"version":""}`})
	if rec.Code != http.StatusConflict || errCode(t, rec) != api.CodeConflict {
		t.Fatalf("old version: %d %s", rec.Code, rec.Body)
	}
	// A file that can't be read (a merge left markers in it) is reported, and kept.
	_ = os.WriteFile(file, []byte("<<<<<<< HEAD\n"), 0o644)
	if rec = do(t, s, req{method: "GET", path: "/api/v1/cases?path=a.py"}); rec.Code != http.StatusUnprocessableEntity || errCode(t, rec) != api.CodeCasesUnreadable ||
		!strings.Contains(rec.Body.String(), `"paths":[".milli/tests/a.py.toml"]`) {
		t.Fatalf("unreadable: %d %s", rec.Code, rec.Body)
	}
	// Its file gone (renamed outside Milli): listed, given to another file.
	_ = os.WriteFile(file, []byte("[[case]]\ninput = 'x'\n"), 0o644)
	_ = os.Rename(filepath.Join(root, "a.py"), filepath.Join(root, "b.py"))
	if rec = do(t, s, req{method: "GET", path: "/api/v1/cases/orphans"}); strings.TrimSpace(rec.Body.String()) != `{"files":[{"path":"a.py","cases":1}]}` {
		t.Fatalf("orphans: %s", rec.Body)
	}
	if rec = do(t, s, req{method: "POST", path: "/api/v1/cases/attach", body: `{"from":"a.py","to":"b.py"}`}); rec.Code != http.StatusOK {
		t.Fatalf("attach: %d %s", rec.Code, rec.Body)
	}
	if rec = do(t, s, req{method: "DELETE", path: "/api/v1/cases?path=b.py"}); rec.Code != http.StatusNoContent {
		t.Fatalf("delete: %d %s", rec.Code, rec.Body)
	}
	if _, err := os.Stat(filepath.Join(root, ".milli")); !os.IsNotExist(err) {
		t.Fatalf(".milli left: %v", err)
	}
	_ = os.WriteFile(filepath.Join(root, "a.py"), nil, 0o644)
	big := strings.Repeat("x", api.MaxTestCaseBytes+1)
	rec = do(t, s, req{method: "PUT", path: "/api/v1/cases", body: `{"path":"a.py","cases":[{"id":"1","input":"` + big + `","expected":""}]}`})
	if rec.Code != http.StatusRequestEntityTooLarge || errCode(t, rec) != api.CodeCaseTooLarge {
		t.Fatalf("too large: %d %s", rec.Code, errCode(t, rec))
	}
	if rec = do(t, s, req{method: "GET", path: "/api/v1/cases?path=../etc/passwd"}); rec.Code != http.StatusBadRequest {
		t.Fatalf("escape: %d", rec.Code)
	}
	// State remembers the test case mode.
	rec = do(t, s, req{method: "PATCH", path: "/api/v1/state", body: `{"testCases":true}`})
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"testCases":true`) {
		t.Fatalf("state: %d %s", rec.Code, rec.Body)
	}
}

// GET /fs/file with the version the page has: 304 without the content when it's unchanged.
func TestReadFileNotModified(t *testing.T) {
	s, root := newTestServer(t)
	if err := os.WriteFile(filepath.Join(root, "a.py"), []byte("print(1)\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	rec := do(t, s, req{method: "GET", path: "/api/v1/fs/file?path=a.py"})
	var f api.FileContent
	if err := json.Unmarshal(rec.Body.Bytes(), &f); err != nil || rec.Code != 200 || rec.Header().Get("ETag") != `"`+f.Version+`"` {
		t.Fatalf("read: %d %v %s", rec.Code, rec.Header(), rec.Body)
	}
	rec = do(t, s, req{method: "GET", path: "/api/v1/fs/file?path=a.py", headers: map[string]string{"If-None-Match": `"` + f.Version + `"`}})
	if rec.Code != http.StatusNotModified || rec.Body.Len() != 0 {
		t.Fatalf("unchanged: %d %q", rec.Code, rec.Body.String())
	}
	if err := os.WriteFile(filepath.Join(root, "a.py"), []byte("print(2)\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	rec = do(t, s, req{method: "GET", path: "/api/v1/fs/file?path=a.py", headers: map[string]string{"If-None-Match": `"` + f.Version + `"`}})
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), "print(2)") {
		t.Fatalf("changed: %d %s", rec.Code, rec.Body)
	}
}
