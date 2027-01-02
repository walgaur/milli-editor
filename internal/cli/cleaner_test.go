package cli

import (
	"errors"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"milli/internal/api"
	"milli/internal/settings"
	"milli/internal/testcases"
	"milli/internal/workspace"
)

// crashArg makes this test binary a stand-in for Milli: it opens temporary files with a
// cleaner, as build does, says where they are, and waits to be killed.
const crashArg = "__milli_test_crash__"

func init() {
	if len(os.Args) != 2 || os.Args[1] != crashArg {
		return
	}
	svc := workspace.NewService(noFolder{}, nil)
	svc.SetCleaner(func(base string) {
		for range 2 { // the second is the one of a restart in place: it must change nothing
			if err := startCleaner(base); err != nil {
				panic(err)
			}
		}
	})
	if err := svc.Init(); err != nil {
		panic(err)
	}
	if _, err := svc.CreateFile("sol.py"); err != nil {
		panic(err)
	}
	os.Stdout.WriteString(svc.Root() + "\n")
	select {}
}

type noFolder struct{}

func (noFolder) RecentFolders() ([]string, string, error) { return nil, "", nil }
func (noFolder) SetLastFolder(string) error               { return nil }

// Milli is killed and never started again: its temporary files go all the same, and so do
// their test cases and STDIN texts. A folder's stay.
func TestCleanerAfterACrash(t *testing.T) {
	ownFolders(t)
	cmd := exec.Command(os.Args[0], crashArg)
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = cmd.Process.Kill() }()
	buf := make([]byte, 4096)
	n, err := out.Read(buf)
	if err != nil {
		t.Fatal(err)
	}
	root := strings.TrimSpace(string(buf[:n]))
	base := filepath.Dir(root)

	casesDir, err := testcases.DefaultDir()
	if err != nil {
		t.Fatal(err)
	}
	folderFile := filepath.Join(t.TempDir(), "kept.py")
	for _, path := range []string{filepath.Join(root, "sol.py"), folderFile} {
		if _, err := testcases.NewStore(casesDir).Put(path, []api.TestCase{{ID: "1", Input: "1"}}, ""); err != nil {
			t.Fatal(err)
		}
	}
	store := settingsStore(t)
	if err := store.SetStdin(api.SaveStdin{Path: "sol.py", Text: "typed"}); err != nil {
		t.Fatal(err)
	}

	// While Milli runs the cleaner keeps the folder locked, against the system's.
	waitUntil(t, "the folder is locked", func() bool {
		dir, err := os.Open(base)
		if err != nil {
			t.Fatal(err)
		}
		defer dir.Close()
		return errors.Is(syscall.Flock(int(dir.Fd()), syscall.LOCK_EX|syscall.LOCK_NB), syscall.EWOULDBLOCK)
	})
	if _, err := os.Stat(filepath.Join(root, "sol.py")); err != nil {
		t.Fatalf("deleted while Milli runs: %v", err)
	}

	if err := cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = cmd.Wait()
	waitUntil(t, "the temporary folder is gone", func() bool {
		_, err := os.Stat(base)
		return errors.Is(err, os.ErrNotExist)
	})
	waitUntil(t, "the STDIN text is gone", func() bool { return len(store.Stdin("")) == 0 })
	kept := testcases.NewStore(casesDir)
	if tc, err := kept.Get(filepath.Join(root, "sol.py")); err != nil || len(tc.Cases) != 0 {
		t.Fatalf("the temporary file's test cases are still there: %+v, %v", tc, err)
	}
	if tc, err := kept.Get(folderFile); err != nil || len(tc.Cases) != 1 {
		t.Fatalf("the test cases of a file in a folder: %+v, %v", tc, err)
	}
}

// The cleaner was killed too (systemd ends a crashed service's other processes): the next
// start deletes what's left, the test cases and STDIN texts as well.
func TestNextStartAfterACrash(t *testing.T) {
	ownFolders(t)
	dead := exec.Command("true")
	if err := dead.Run(); err != nil {
		t.Fatal(err)
	}
	base := filepath.Join(os.Getenv("TMPDIR"), "milli-temp-1")
	file := filepath.Join(base, "files", "sol.py")
	if err := os.MkdirAll(filepath.Dir(file), 0o700); err != nil {
		t.Fatal(err)
	}
	for path, text := range map[string]string{file: "", filepath.Join(base, "owner"): strconv.Itoa(dead.Process.Pid)} {
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	casesDir, err := testcases.DefaultDir()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := testcases.NewStore(casesDir).Put(file, []api.TestCase{{ID: "1", Input: "1"}}, ""); err != nil {
		t.Fatal(err)
	}
	store := settingsStore(t)
	if err := store.SetStdin(api.SaveStdin{Path: "sol.py", Text: "typed"}); err != nil {
		t.Fatal(err)
	}
	if err := store.PatchState(api.StatePatch{LanguageOverrides: map[string]string{file: "c"}}); err != nil {
		t.Fatal(err)
	}

	ws := workspace.NewService(noFolder{}, nil)
	if err := openWorkspace(ws, store, slog.New(slog.DiscardHandler)); err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	if _, err := os.Stat(base); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the crashed Milli's folder is still there: %v", err)
	}
	if tc, err := testcases.NewStore(casesDir).Get(file); err != nil || len(tc.Cases) != 0 {
		t.Fatalf("its test cases are still there: %+v, %v", tc, err)
	}
	if st, err := store.State(); err != nil || len(st.LanguageOverrides) != 0 {
		t.Fatalf("its language is still there: %v, %v", st.LanguageOverrides, err)
	}
	if left := store.Stdin(""); len(left) != 0 {
		t.Fatalf("its STDIN texts are still there: %v", left)
	}
}

// ownFolders gives the test its own temp, config, state, data and cache folders.
func ownFolders(t *testing.T) {
	t.Helper()
	for _, name := range []string{"TMPDIR", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME"} {
		t.Setenv(name, t.TempDir())
	}
}

func settingsStore(t *testing.T) *settings.Store {
	t.Helper()
	dir, err := settings.DefaultDir()
	if err != nil {
		t.Fatal(err)
	}
	state, err := settings.DefaultStateDir()
	if err != nil {
		t.Fatal(err)
	}
	store, err := settings.NewStore(dir, state, nil)
	if err != nil {
		t.Fatal(err)
	}
	return store
}

func waitUntil(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(10 * time.Second); !ok(); time.Sleep(20 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("waited in vain: %s", what)
		}
	}
}
