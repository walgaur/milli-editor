package tray

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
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
	got := AutostartEntry(`/home/a b/my "apps"/milli`)
	if !strings.Contains(got, `Exec="/home/a b/my \"apps\"/milli" tray --from-autostart`) {
		t.Errorf("Exec line not quoted:\n%s", got)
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

func TestStatusLabel(t *testing.T) {
	if got := statusLabel(State{Running: true, Port: 7070}); got != "● Running on port 7070" {
		t.Errorf("running: %q", got)
	}
	if got := statusLabel(State{}); got != "○ Stopped" {
		t.Errorf("stopped: %q", got)
	}
}
