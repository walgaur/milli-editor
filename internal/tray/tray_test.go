package tray

import (
	"bytes"
	"errors"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestAutostartOnOff(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", dir)
	if AutostartEnabled() {
		t.Fatal("enabled before anything was written")
	}
	if err := SetAutostart(true, "/usr/bin/milli"); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(dir, "autostart", "milli-tray.desktop"))
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"[Desktop Entry]", "Type=Application", "Exec=/usr/bin/milli tray --from-autostart", "NoDisplay=true"} {
		if !strings.Contains(string(data), want) {
			t.Errorf("autostart file lacks %q:\n%s", want, data)
		}
	}
	if !AutostartEnabled() {
		t.Error("not enabled after turning it on")
	}
	if err := SetAutostart(false, ""); err != nil {
		t.Fatal(err)
	}
	if AutostartEnabled() {
		t.Error("still enabled after turning it off")
	}
	if err := SetAutostart(false, ""); err != nil {
		t.Errorf("turning off twice: %v", err)
	}
}

func TestAutostartQuotesThePath(t *testing.T) {
	got := autostartEntry(`/home/a b/my "apps"/milli`)
	if !strings.Contains(got, `Exec="/home/a b/my \"apps\"/milli" tray --from-autostart`) {
		t.Errorf("Exec line not quoted:\n%s", got)
	}
	if !strings.Contains(got, "TryExec=/home/a b/my \"apps\"/milli\n") {
		t.Errorf("TryExec isn't the plain path:\n%s", got)
	}
}

// An entry from an older Milli gets its TryExec line; one changed by hand stays as it is.
func TestRefreshAutostart(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", dir)
	const exe = "/usr/bin/milli"
	file := filepath.Join(dir, "autostart", autostartFile)
	if err := RefreshAutostart(exe); err != nil || AutostartEnabled() {
		t.Fatalf("no entry: err %v, enabled %v", err, AutostartEnabled())
	}
	if err := SetAutostart(true, exe); err != nil {
		t.Fatal(err)
	}
	old := strings.Replace(autostartEntry(exe), "TryExec="+exe+"\n", "", 1)
	for text, want := range map[string]string{old: autostartEntry(exe), old + "Hidden=true\n": old + "Hidden=true\n"} {
		if err := os.WriteFile(file, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := RefreshAutostart(exe); err != nil {
			t.Fatal(err)
		}
		if got, _ := os.ReadFile(file); string(got) != want {
			t.Errorf("refreshed:\n%s\nwant:\n%s", got, want)
		}
	}
}

func TestNoDesktop(t *testing.T) {
	t.Setenv("DISPLAY", "")
	t.Setenv("WAYLAND_DISPLAY", "")
	if HasDesktop() {
		t.Fatal("HasDesktop without DISPLAY or WAYLAND_DISPLAY")
	}
	if err := CheckPanel(); !errors.Is(err, ErrNoDesktop) {
		t.Fatalf("CheckPanel = %v, want ErrNoDesktop", err)
	}
	t.Setenv("WAYLAND_DISPLAY", "wayland-0")
	if !HasDesktop() {
		t.Fatal("HasDesktop with WAYLAND_DISPLAY set")
	}
}

func TestGnomeHint(t *testing.T) {
	t.Setenv("XDG_CURRENT_DESKTOP", "KDE")
	if gnomeHint() != "." {
		t.Errorf("KDE got a GNOME hint: %q", gnomeHint())
	}
	t.Setenv("XDG_CURRENT_DESKTOP", "ubuntu:GNOME")
	if h := gnomeHint(); !strings.Contains(h, "gnome-extensions enable appindicatorsupport@rgcjonas.gmail.com") {
		t.Errorf("GNOME hint lacks the enable command: %q", h)
	}
}

func TestLabels(t *testing.T) {
	running := State{Running: true, Port: 7070}
	if got := statusText(running); got != "Running on port 7070" {
		t.Errorf("status: %q", got)
	}
	if got := statusText(State{}); got != "Stopped" {
		t.Errorf("stopped: %q", got)
	}
	if got := tooltip(running); got != "Milli: Running on port 7070" {
		t.Errorf("tooltip, nothing running: %q", got)
	}
	running.Runs = []Program{{File: "a.py"}, {File: "b.cpp"}}
	if got := tooltip(running); got != "Milli: Running on port 7070 · 2 programs running" {
		t.Errorf("tooltip, two running: %q", got)
	}
	now := time.Date(2026, 12, 4, 15, 30, 0, 0, time.Local)
	today := time.Date(2026, 12, 4, 14, 2, 41, 0, time.Local)
	if got := runLabel(Program{File: "solve.py", Started: today}, now); got != "Stop solve.py · since 14:02" {
		t.Errorf("run label: %q", got)
	}
	if got := runLabel(Program{File: "solve.py", Started: today.AddDate(0, 0, -1)}, now); got != "Stop solve.py · since 3 Dec 14:02" {
		t.Errorf("run label from yesterday: %q", got)
	}
	if got := runLabel(Program{File: "bfs.cpp", Compiling: true}, now); got != "Stop bfs.cpp · compiling" {
		t.Errorf("compiling label: %q", got)
	}
	// The label doesn't change as time passes, so updates don't close an open submenu.
	r := Program{File: "solve.py", Started: today}
	if runLabel(r, now) != runLabel(r, now.Add(10*time.Minute)) {
		t.Error("the label changes while the program runs")
	}
}

func TestShortName(t *testing.T) {
	for _, name := range []string{"solve.py", "exactly_thirty_two_chars_long.py"} {
		if got := shortName(name, 32); got != name {
			t.Errorf("shortName(%q) = %q: a short name must stay as it is", name, got)
		}
	}
	for _, c := range []struct{ in, start, ext string }{
		{"my_really_long_binary_search_solution.py", "my_really_long_", ".py"},
		{"ünïcödé_ünïcödé_ünïcödé_ünïcödé_ünïcödé.cpp", "ünïcödé_ünïcödé_", ".cpp"},
		{"a_file_with_a_rather_long_extension.typescript", "a_file_with_", ".typescript"},
	} {
		got := shortName(c.in, 32)
		if n := len([]rune(got)); n > 32 || !strings.Contains(got, "…") ||
			!strings.HasPrefix(got, c.start) || !strings.HasSuffix(got, c.ext) {
			t.Errorf("shortName(%q) = %q (%d characters): want at most 32, its start, \"…\" and %s", c.in, got, n, c.ext)
		}
	}
}

func TestTrayLook(t *testing.T) {
	for _, c := range []struct {
		running, working, failed bool
		want                     string
	}{
		{true, false, false, "running"},
		{false, false, false, "stopped"},
		{false, false, true, "error"},
		{true, false, true, "running"}, // running again: the failure is over
		{false, true, true, "busy"},
		{true, true, false, "busy"},
	} {
		if got := trayLook(c.running, c.working, c.failed).name; got != c.want {
			t.Errorf("trayLook(running=%v, working=%v, failed=%v) = %s, want %s", c.running, c.working, c.failed, got, c.want)
		}
	}
	for _, icon := range [][]byte{iconRunning, iconStopped, iconError, iconBusy} {
		img, err := png.Decode(bytes.NewReader(icon))
		if err != nil || img.Bounds().Dx() != 64 {
			t.Fatalf("tray icon: %v %v", err, img)
		}
		if _, _, _, a := img.At(0, 0).RGBA(); a != 0 {
			t.Error("tray icon has a background: the corner should be transparent")
		}
	}
}

func TestDots(t *testing.T) {
	img, err := png.Decode(bytes.NewReader(dot("running")))
	if err != nil {
		t.Fatal(err)
	}
	if b := img.Bounds(); b.Dx() != 16 || b.Dy() != 16 {
		t.Fatalf("size %v", b)
	}
	r, g, b, a := img.At(8, 8).RGBA()
	if a>>8 != 255 || g>>8 != 0xb9 || r>>8 != 0x3f || b>>8 != 0x50 {
		t.Errorf("centre of the running dot isn't solid green: %d %d %d %d", r>>8, g>>8, b>>8, a>>8)
	}
	if _, _, _, a := img.At(0, 0).RGBA(); a != 0 {
		t.Errorf("corner isn't transparent: alpha %d", a>>8)
	}
}
