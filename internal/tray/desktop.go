package tray

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/godbus/dbus/v5"

	"milli/internal/fsutil"
)

// watcherName is the D-Bus name of the panel side of StatusNotifierItem: KDE, XFCE,
// Cinnamon, MATE, Budgie, and GNOME with the AppIndicator extension provide it.
const watcherName = "org.kde.StatusNotifierWatcher"

// ErrNoDesktop means there is no graphical session (a server, or an SSH login).
var ErrNoDesktop = errors.New("no desktop session found: the tray icon needs a desktop such as GNOME, KDE or XFCE")

// HasDesktop reports whether this process runs inside a graphical session.
func HasDesktop() bool {
	return os.Getenv("WAYLAND_DISPLAY") != "" || os.Getenv("DISPLAY") != ""
}

// CheckPanel returns nil when the desktop's panel can show tray icons, otherwise an error
// saying what to install.
func CheckPanel() error {
	if !HasDesktop() {
		return ErrNoDesktop
	}
	conn, err := dbus.SessionBus()
	if err != nil {
		return fmt.Errorf("can't reach the desktop's message bus (D-Bus): %w", err)
	}
	var has bool
	if err := conn.BusObject().Call("org.freedesktop.DBus.NameHasOwner", 0, watcherName).Store(&has); err != nil {
		return fmt.Errorf("ask D-Bus about tray support: %w", err)
	}
	if has {
		return nil
	}
	return errors.New("your desktop's top bar doesn't show tray icons yet" + gnomeHint())
}

// gnomeHint explains GNOME's missing piece: tray icons need the AppIndicator extension.
func gnomeHint() string {
	if !strings.Contains(strings.ToLower(os.Getenv("XDG_CURRENT_DESKTOP")), "gnome") {
		return "."
	}
	install := "install the GNOME extension \"AppIndicator and KStatusNotifierItem Support\""
	for _, m := range []struct{ bin, cmd string }{
		{"dnf", "sudo dnf install gnome-shell-extension-appindicator"},
		{"apt-get", "sudo apt install gnome-shell-extension-appindicator"},
		{"pacman", "sudo pacman -S gnome-shell-extension-appindicator"},
		{"zypper", "sudo zypper install gnome-shell-extension-appindicator"},
	} {
		if _, err := exec.LookPath(m.bin); err == nil {
			install = m.cmd
			break
		}
	}
	return ".\nOn GNOME, tray icons need the AppIndicator extension:\n" +
		"  " + install + "\n" +
		"  gnome-extensions enable appindicatorsupport@rgcjonas.gmail.com\n" +
		"then log out and back in."
}

// --- autostart: the desktop starts ~/.config/autostart/*.desktop at every login ---

const autostartFile = "milli-tray.desktop"

// autostartPath is $XDG_CONFIG_HOME/autostart/milli-tray.desktop.
func autostartPath() (string, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "autostart", autostartFile), nil
}

// AutostartEnabled reports whether the tray starts at login.
func AutostartEnabled() bool {
	p, err := autostartPath()
	if err != nil {
		return false
	}
	_, err = os.Stat(p)
	return err == nil
}

// autostartEntry is the desktop entry that starts `<exe> tray` at login. TryExec: the
// desktop skips it once Milli is removed.
func autostartEntry(exe string) string {
	return "[Desktop Entry]\n" +
		"Type=Application\n" +
		"Name=Milli tray\n" +
		"Comment=Milli in the top bar\n" +
		tryExec(exe) +
		"Exec=" + quoteExec(exe) + " tray --from-autostart\n" +
		"NoDisplay=true\n" +
		"X-GNOME-Autostart-enabled=true\n"
}

// tryExec is the entry's TryExec line: a path of its own, never quoted.
func tryExec(exe string) string {
	return "TryExec=" + strings.ReplaceAll(exe, `\`, `\\`) + "\n"
}

// quoteExec quotes a program path for a desktop entry's Exec line when needed.
func quoteExec(s string) string {
	if !strings.ContainsAny(s, " \t\"'\\$`") {
		return s
	}
	return `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`, "`", "\\`", "$", `\$`).Replace(s) + `"`
}

// SetAutostart turns starting the tray at login on (for the milli at exe) or off.
func SetAutostart(on bool, exe string) error {
	p, err := autostartPath()
	if err != nil {
		return err
	}
	if !on {
		if err := os.Remove(p); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return err
	}
	return fsutil.WriteThrough(p, []byte(autostartEntry(exe)), 0o644)
}

// RefreshAutostart brings an entry an older Milli wrote up to date (it had no TryExec).
// One that was changed by hand, or isn't there, is left alone.
func RefreshAutostart(exe string) error {
	p, err := autostartPath()
	if err != nil {
		return err
	}
	now := autostartEntry(exe)
	data, err := os.ReadFile(p)
	if err != nil || string(data) != strings.Replace(now, tryExec(exe), "", 1) {
		return nil
	}
	return fsutil.WriteThrough(p, []byte(now), 0o644)
}

// --- browser and clipboard ---

// openURL opens a link in the default browser.
func openURL(link string) error {
	cmd := exec.Command("xdg-open", link)
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("open the browser: %w", err)
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

// clipboardCommand is the command that copies stdin to the clipboard, or nil if none is
// installed: wl-copy on Wayland, xclip or xsel on X11.
func clipboardCommand() []string {
	var options [][]string
	if os.Getenv("WAYLAND_DISPLAY") != "" {
		options = append(options, []string{"wl-copy"})
	}
	options = append(options, []string{"xclip", "-selection", "clipboard"}, []string{"xsel", "--clipboard", "--input"})
	for _, o := range options {
		if _, err := exec.LookPath(o[0]); err == nil {
			return o
		}
	}
	return nil
}

// canCopy reports whether copyText can work here.
func canCopy() bool { return clipboardCommand() != nil }

// copyText puts text on the clipboard.
func copyText(text string) error {
	c := clipboardCommand()
	if c == nil {
		return errors.New("no clipboard tool found (install wl-clipboard or xclip)")
	}
	cmd := exec.Command(c[0], c[1:]...)
	cmd.Stdin = strings.NewReader(text)
	return cmd.Run()
}
