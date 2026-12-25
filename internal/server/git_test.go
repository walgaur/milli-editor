package server

import (
	"encoding/json"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"milli/internal/api"
	"milli/internal/git"
	"milli/internal/testenv"
)

func TestGitEndpoints(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		testenv.Need(t, "git", "git not installed")
	}
	base, root := newTestServer(t)
	gitDo := func(args ...string) {
		cmd := exec.Command("git", append([]string{"-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"}, args...)...)
		cmd.Dir = root
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	if err := os.WriteFile(filepath.Join(root, "a.py"), []byte("print(1)\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	gitDo("init", "-q")
	gitDo("add", "-A")
	gitDo("commit", "-q", "-m", "x")
	cfg := base.cfg
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	cfg.Git = git.NewTracker(cfg.Workspace.Root, func() bool { return true }, cfg.Workspace.Events, log)
	s := New(cfg)

	_ = os.WriteFile(filepath.Join(root, "a.py"), []byte("print(2)\n"), 0o644)
	_ = os.WriteFile(filepath.Join(root, "b.py"), []byte("new\n"), 0o644)
	var st api.GitStatus
	_ = json.Unmarshal(do(t, s, req{method: "GET", path: "/api/v1/git/status"}).Body.Bytes(), &st)
	if !st.Repo || st.Files["a.py"] != "M" || st.Files["b.py"] != "U" {
		t.Fatalf("status = %+v", st)
	}
	var o api.GitOriginal
	_ = json.Unmarshal(do(t, s, req{method: "GET", path: "/api/v1/git/original?path=a.py"}).Body.Bytes(), &o)
	if !o.Exists || o.Content != "print(1)\n" {
		t.Fatalf("original = %+v", o)
	}
	_ = json.Unmarshal(do(t, s, req{method: "GET", path: "/api/v1/git/original?path=b.py"}).Body.Bytes(), &o)
	if o.Exists {
		t.Fatalf("a new file has no original: %+v", o)
	}
	if rec := do(t, s, req{method: "GET", path: "/api/v1/git/original?path=../x"}); rec.Code != 400 {
		t.Fatalf("outside the folder: %d", rec.Code)
	}
}
