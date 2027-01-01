package workspace

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"testing"
	"time"

	"milli/internal/api"
	"milli/internal/testcases"
)

// isolateTemp points the OS temp dir at a test folder so temporary files never touch /tmp.
func isolateTemp(t *testing.T) string {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	must(t, err)
	t.Setenv("TMPDIR", dir)
	t.Setenv("TMP", dir)
	t.Setenv("TEMP", dir)
	return dir
}

func TestInitWithoutFolderUsesTemporaryAndPrompts(t *testing.T) {
	tmp := isolateTemp(t)
	store := &memStore{}
	svc := NewService(store, nil)
	must(t, svc.Init())
	info := svc.Info()
	if !info.Temporary || !info.Prompt || info.Missing != "" || info.Name != "Temporary files" {
		t.Fatalf("info = %+v", info)
	}
	if !filepath.IsAbs(info.Root) || filepath.Dir(filepath.Dir(info.Root)) != tmp {
		t.Fatalf("root %q not under %q", info.Root, tmp)
	}
	if st, err := os.Stat(filepath.Dir(info.Root)); err != nil || st.Mode().Perm() != 0o700 {
		t.Fatalf("temporary folder not private: %v %v", st, err)
	}
	// Writing a file counts as choosing temporary files.
	_, err := svc.CreateFile("a.py")
	must(t, err)
	if svc.Info().Prompt {
		t.Fatal("prompt still shown after creating a file")
	}

	// Close deletes everything and reports what was deleted.
	n, err := svc.Close()
	must(t, err)
	if n != 1 {
		t.Fatalf("deleted %d files, want 1", n)
	}
	if _, err := os.Stat(filepath.Dir(info.Root)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("temporary folder still exists: %v", err)
	}
}

// Restarting in place as a new version (same process id): the old one leaves the temporary
// files, the new one takes them over without asking again where to save.
func TestRestartKeepsTemporaryFiles(t *testing.T) {
	isolateTemp(t)
	old := NewService(&memStore{}, nil)
	must(t, old.Init())
	_, err := old.CreateFile("a.py")
	must(t, err)
	root := old.Info().Root
	old.KeepTemporary()
	n, err := old.Close()
	must(t, err)
	if n != 0 {
		t.Fatalf("deleted %d files on a restart", n)
	}

	next := NewService(&memStore{}, nil)
	must(t, next.Init())
	info := next.Info()
	if info.Root != root || !info.Temporary || info.Prompt {
		t.Fatalf("after the restart: %+v, want root %q, no prompt", info, root)
	}
	if _, err := os.Stat(filepath.Join(root, "a.py")); err != nil {
		t.Fatalf("the file is gone: %v", err)
	}
	// A real stop still deletes them.
	n, err = next.Close()
	must(t, err)
	if n != 1 {
		t.Fatalf("deleted %d files, want 1", n)
	}
}

func TestInitMissingFolderReported(t *testing.T) {
	isolateTemp(t)
	gone := filepath.Join(t.TempDir(), "gone")
	store := &memStore{}
	store.st.LastFolder = gone
	svc := NewService(store, nil)
	must(t, svc.Init())
	if info := svc.Info(); !info.Temporary || !info.Prompt || info.Missing != gone {
		t.Fatalf("info = %+v", info)
	}
	defer svc.Close()
}

func TestSwitchBetweenFolderAndTemporaryKeepsFiles(t *testing.T) {
	isolateTemp(t)
	store := &memStore{}
	svc := NewService(store, nil)
	must(t, svc.Init())
	defer svc.Close()
	_, err := svc.CreateFile("keep.c")
	must(t, err)
	tempRoot := svc.Root()

	folder := newRoot(t)
	must(t, svc.Open(folder))
	if info := svc.Info(); info.Temporary || info.Prompt || info.Root != folder {
		t.Fatalf("info = %+v", info)
	}
	if store.st.LastFolder != folder {
		t.Fatalf("last folder = %q", store.st.LastFolder)
	}

	must(t, svc.UseTemporary())
	if svc.Root() != tempRoot || !svc.Info().Temporary {
		t.Fatalf("temporary root changed: %q", svc.Root())
	}
	if _, err := svc.Read("keep.c"); err != nil {
		t.Fatalf("temporary file lost: %v", err)
	}
	if store.st.LastFolder != "" {
		t.Fatalf("temporary files remembered as last folder: %q", store.st.LastFolder)
	}
	// Opening the temporary folder by path is the same as UseTemporary.
	must(t, svc.Open(folder))
	must(t, svc.Open(tempRoot))
	if !svc.Info().Temporary || store.st.LastFolder != "" {
		t.Fatal("opening the temporary path didn't switch to temporary files")
	}
}

func TestMoveTemporary(t *testing.T) {
	isolateTemp(t)
	svc := NewService(&memStore{}, nil)
	must(t, svc.Init())
	defer svc.Close()
	tempRoot := svc.Root()
	must(t, svc.CreateDir("graphs"))
	for _, f := range []string{"a.py", "graphs/bfs.cpp", "graphs/dfs.cpp"} {
		_, err := svc.CreateFile(f)
		must(t, err)
	}
	saved, err := svc.Read("graphs/bfs.cpp")
	must(t, err)
	_, err = svc.Save(apiSave("graphs/bfs.cpp", "new bfs", saved.Version))
	must(t, err)

	dst := newRoot(t)
	must(t, os.MkdirAll(filepath.Join(dst, "graphs"), 0o755))
	must(t, os.WriteFile(filepath.Join(dst, "graphs", "bfs.cpp"), []byte("old bfs"), 0o644))
	must(t, os.WriteFile(filepath.Join(dst, "other.txt"), []byte("untouched"), 0o644))

	// Conflicts are listed; nothing moves.
	err = svc.MoveTemporary(dst, false)
	var conflict *MoveConflictError
	if !errors.As(err, &conflict) || !errors.Is(err, ErrExists) || !slices.Equal(conflict.Paths, []string{"graphs/bfs.cpp"}) {
		t.Fatalf("err = %v", err)
	}
	if !svc.Info().Temporary {
		t.Fatal("switched folders despite the conflict")
	}
	if _, err := os.Stat(filepath.Join(dst, "a.py")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("moved files despite the conflict")
	}

	// With overwrite: merged, replaced, originals removed, folder opened.
	must(t, svc.MoveTemporary(dst, true))
	if info := svc.Info(); info.Temporary || info.Root != dst {
		t.Fatalf("info after move = %+v", info)
	}
	for f, want := range map[string]string{"a.py": "", "graphs/bfs.cpp": "new bfs", "graphs/dfs.cpp": "", "other.txt": "untouched"} {
		got, err := os.ReadFile(filepath.Join(dst, filepath.FromSlash(f)))
		if err != nil || string(got) != want {
			t.Fatalf("%s = %q, %v; want %q", f, got, err, want)
		}
	}
	if st, err := os.Stat(filepath.Join(dst, "a.py")); err != nil || st.Mode().Perm()&0o044 == 0 {
		t.Fatalf("moved file kept private permissions: %v", st.Mode())
	}
	entries, err := os.ReadDir(tempRoot)
	must(t, err)
	if len(entries) != 0 {
		t.Fatalf("temporary files left: %v", entries)
	}
	// No longer temporary: moving again is refused.
	if err := svc.MoveTemporary(dst, false); !errors.Is(err, ErrNotTemporary) {
		t.Fatalf("second move err = %v", err)
	}
}

func TestMoveTemporaryFileFolderClash(t *testing.T) {
	isolateTemp(t)
	svc := NewService(&memStore{}, nil)
	must(t, svc.Init())
	defer svc.Close()
	must(t, svc.CreateDir("x"))
	dst := newRoot(t)
	must(t, os.WriteFile(filepath.Join(dst, "x"), nil, 0o644))
	if err := svc.MoveTemporary(dst, true); !errors.Is(err, ErrExists) {
		t.Fatalf("err = %v", err)
	}
	if err := svc.MoveTemporary(svc.Root(), false); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("move into itself err = %v", err)
	}
	if err := svc.MoveTemporary("relative", false); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("relative err = %v", err)
	}
}

func TestCleanStaleTemporary(t *testing.T) {
	tmp := isolateTemp(t)
	mk := func(name, owner string, age time.Duration) string {
		dir := filepath.Join(tmp, name)
		must(t, os.MkdirAll(filepath.Join(dir, tempFilesDir), 0o700))
		if owner != "" {
			must(t, os.WriteFile(filepath.Join(dir, tempOwnerFile), []byte(owner), 0o600))
		}
		old := time.Now().Add(-age)
		must(t, os.Chtimes(dir, old, old))
		return dir
	}
	dead := mk(tempPrefix+"dead", "999999999", 0)
	live := mk(tempPrefix+"live", strconv.Itoa(os.Getppid()), 0) // the test runner's parent is alive
	mine := mk(tempPrefix+"mine", strconv.Itoa(os.Getpid()), 0)
	fresh := mk(tempPrefix+"fresh", "", 0)
	orphan := mk(tempPrefix+"orphan", "", time.Hour)
	other := mk("unrelated", "999999999", 0)

	cleanStaleTemporary()
	for dir, wantKept := range map[string]bool{dead: false, live: true, mine: true, fresh: true, orphan: false, other: true} {
		_, err := os.Stat(dir)
		if kept := err == nil; kept != wantKept {
			t.Errorf("%s kept=%v, want %v", filepath.Base(dir), kept, wantKept)
		}
	}
}

func TestInfoRecentFolders(t *testing.T) {
	isolateTemp(t)
	a, b := newRoot(t), newRoot(t)
	gone := filepath.Join(t.TempDir(), "gone")
	store := &memStore{}
	store.st.RecentFolders = []string{a, gone, b}
	svc := NewService(store, nil)
	must(t, svc.Open(a))
	if got := svc.Info().Recent; !slices.Equal(got, []string{b}) {
		t.Fatalf("recent = %v (open folder and missing ones are left out)", got)
	}
}

func apiSave(path, content, base string) api.SaveFileRequest {
	return api.SaveFileRequest{Path: path, Content: content, BaseVersion: base}
}

func TestMakeFolder(t *testing.T) {
	parent := newRoot(t)
	got, err := MakeFolder(parent, "dsa")
	must(t, err)
	if st, err := os.Stat(got); err != nil || !st.IsDir() || got != filepath.Join(parent, "dsa") {
		t.Fatalf("made %q: %v", got, err)
	}
	if _, err := MakeFolder(parent, "dsa"); !errors.Is(err, ErrExists) {
		t.Fatalf("duplicate err = %v", err)
	}
	for _, bad := range []string{"", ".", "..", "a/b", `a\b`} {
		if _, err := MakeFolder(parent, bad); !errors.Is(err, ErrInvalidPath) {
			t.Fatalf("%q err = %v", bad, err)
		}
	}
	if _, err := MakeFolder("relative", "x"); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("relative parent err = %v", err)
	}
}

func TestTestCasesFollowFiles(t *testing.T) {
	isolateTemp(t)
	cases := testcases.NewStore(filepath.Join(t.TempDir(), "cache"))
	svc := NewService(&memStore{}, nil)
	svc.SetTestCases(stores(cases))
	must(t, svc.Init())
	defer svc.Close()
	tempRoot := svc.Root()
	must(t, svc.CreateDir("g"))
	for _, f := range []string{"a.py", "g/b.py"} {
		_, err := svc.CreateFile(f)
		must(t, err)
		saveCases(t, svc, f, f)
	}
	get := func(rel string) string {
		t.Helper()
		got, err := svc.TestCases(rel)
		must(t, err)
		if len(got.Cases) == 0 {
			return ""
		}
		return got.Cases[0].Input
	}
	if get("a.py") != "a.py" {
		t.Fatal("cases not saved")
	}
	if _, err := svc.TestCases(""); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("root err = %v", err)
	}
	if _, err := svc.TestCases("../x"); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("escape err = %v", err)
	}

	must(t, svc.Rename("g", "h"))
	if get("g/b.py") != "" || get("h/b.py") != "g/b.py" {
		t.Fatal("folder rename didn't move the cases")
	}
	must(t, svc.Rename("a.py", "c.py"))
	if get("c.py") != "a.py" {
		t.Fatal("file rename didn't move the cases")
	}
	must(t, svc.Delete("h"))
	if get("h/b.py") != "" {
		t.Fatal("deleted folder's cases kept")
	}

	inData := func(abs string) int {
		got, _ := cases.Get(abs)
		return len(got.Cases)
	}
	// Saving the temporary files to a folder takes the cases along, into the folder.
	dst := newRoot(t)
	must(t, svc.MoveTemporary(dst, false))
	if get("c.py") != "a.py" || inData(filepath.Join(tempRoot, "c.py")) != 0 || inData(filepath.Join(dst, "c.py")) != 0 {
		t.Fatal("cases didn't follow Save to a Folder")
	}
	if _, err := os.Stat(filepath.Join(dst, ".milli", "tests", "c.py.toml")); err != nil {
		t.Fatalf("not in the folder: %v", err)
	}

	// Temporary files' cases are deleted when milli stops.
	must(t, svc.UseTemporary())
	_, err := svc.CreateFile("t.py")
	must(t, err)
	saveCases(t, svc, "t.py", "t")
	if inData(filepath.Join(tempRoot, "t.py")) != 1 {
		t.Fatal("the temporary files' cases aren't in the data folder")
	}
	_, err = svc.Close()
	must(t, err)
	if inData(filepath.Join(tempRoot, "t.py")) != 0 {
		t.Fatal("temporary file's cases survived Close")
	}
	if _, err := os.Stat(filepath.Join(dst, ".milli", "tests", "c.py.toml")); err != nil {
		t.Fatal("folder file's cases deleted by Close")
	}
}

// Process ids are public: a folder another user put in the temp folder with Milli's id in
// it (open to others, or a link to somewhere else) isn't taken over after a restart.
func TestRestartTakesOnlyItsOwnPrivateFolder(t *testing.T) {
	tmp := isolateTemp(t)
	pid := []byte(strconv.Itoa(os.Getpid()))
	plant := func(name string, mode os.FileMode) string {
		t.Helper()
		dir := filepath.Join(tmp, name)
		must(t, os.MkdirAll(filepath.Join(dir, tempFilesDir), 0o700))
		must(t, os.WriteFile(filepath.Join(dir, tempOwnerFile), pid, 0o600))
		must(t, os.Chmod(dir, mode))
		return dir
	}
	// Names that sort before any folder os.MkdirTemp makes.
	plant(tempPrefix+"0open", 0o777)
	elsewhere := plant("elsewhere", 0o700)
	must(t, os.Symlink(elsewhere, filepath.Join(tmp, tempPrefix+"0link")))
	openFiles := plant(tempPrefix+"0files", 0o700)
	must(t, os.Chmod(filepath.Join(openFiles, tempFilesDir), 0o777))

	if base, _, ok := ownTemporary(); ok {
		t.Fatalf("took over %s", base)
	}
	base, root, err := createTemporary()
	must(t, err)
	got, gotRoot, ok := ownTemporary()
	if !ok || got != base || gotRoot != root {
		t.Fatalf("got %q %q %v, want its own %q", got, gotRoot, ok, base)
	}
}

// DeleteTemporary only ever deletes the temporary folder of the process it's told.
func TestDeleteTemporaryChecksTheFolder(t *testing.T) {
	tmp := isolateTemp(t)
	base, root, err := createTemporary()
	must(t, err)
	if err := DeleteTemporary(base, os.Getpid()+1); err == nil {
		t.Fatal("deleted another process's")
	}
	other := filepath.Join(tmp, "project")
	must(t, os.Mkdir(other, 0o700))
	must(t, os.WriteFile(filepath.Join(other, tempOwnerFile), []byte(strconv.Itoa(os.Getpid())), 0o600))
	if err := DeleteTemporary(other, os.Getpid()); err == nil {
		t.Fatal("deleted a folder that isn't a temporary one")
	}
	file := filepath.Join(root, "graphs", "a.py")
	if TemporaryGone(file) || TemporaryGone(filepath.Join(other, "a.py")) {
		t.Fatal("gone while it's there")
	}
	must(t, DeleteTemporary(base, os.Getpid()))
	must(t, DeleteTemporary(base, os.Getpid())) // nothing left: fine
	if !TemporaryGone(file) {
		t.Fatal("not gone after the folder was deleted")
	}
	if TemporaryGone(filepath.Join(tmp, "missing", "a.py")) {
		t.Fatal("a missing folder that isn't a temporary one counts as one")
	}
}

// Temporary files deleted from outside while Milli runs: choosing them again makes a new
// folder, with a cleaner of its own.
func TestTemporaryFolderDeletedOutside(t *testing.T) {
	isolateTemp(t)
	svc := NewService(&memStore{}, nil)
	var cleaned []string
	svc.SetCleaner(func(base string) { cleaned = append(cleaned, base) })
	must(t, svc.Init())
	defer svc.Close()
	first := filepath.Dir(svc.Root())
	must(t, svc.UseTemporary())
	must(t, os.RemoveAll(first))
	must(t, svc.UseTemporary())
	second := filepath.Dir(svc.Root())
	if second == first || !slices.Equal(cleaned, []string{first, second}) {
		t.Fatalf("folders %s, %s; cleaners for %v", first, second, cleaned)
	}
	_, err := svc.CreateFile("a.py")
	must(t, err)
}
