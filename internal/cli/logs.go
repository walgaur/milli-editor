package cli

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"os"
	"runtime"
	"strings"
	"sync"
	"syscall"

	"milli/internal/api"
)

// logLevel is the level MILLI_LOG asks for: debug, info (the default), warn or error.
func logLevel() slog.Level {
	switch strings.ToLower(os.Getenv("MILLI_LOG")) {
	case "debug":
		return slog.LevelDebug
	case "warn", "warning":
		return slog.LevelWarn
	case "error":
		return slog.LevelError
	}
	return slog.LevelInfo
}

// newLogger logs to w at MILLI_LOG's level, and keeps the latest warnings and errors in
// recent for Copy diagnostics (when run as the service, the log is in the journal, which
// the page can't read).
func newLogger(w io.Writer) (*slog.Logger, *recentLog) {
	recent := &recentLog{max: 100}
	return slog.New(slog.NewMultiHandler(
		slog.NewTextHandler(w, &slog.HandlerOptions{Level: logLevel()}),
		slog.NewTextHandler(recent, &slog.HandlerOptions{Level: slog.LevelWarn}),
	)), recent
}

// recentLog keeps the last lines written to it (each a log record).
type recentLog struct {
	mu    sync.Mutex
	max   int
	lines []string
}

func (r *recentLog) Write(p []byte) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.lines = append(r.lines, strings.TrimRight(string(p), "\n"))
	if len(r.lines) > r.max {
		r.lines = r.lines[len(r.lines)-r.max:]
	}
	return len(p), nil
}

func (r *recentLog) Lines() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]string(nil), r.lines...)
}

// diagnostics is what Copy diagnostics (Settings → General → About) puts on the clipboard,
// for a bug report: how this Milli was built and runs, on what, what it found, and what
// went wrong lately. Nothing leaves the machine unless it's pasted somewhere.
type diagnostics struct {
	about     api.About
	inService bool
	cgroups   func() bool
	languages func(context.Context) []api.Language
	problem   func() string // settings.toml can't be saved, and why
	recent    *recentLog
}

func (d diagnostics) text(ctx context.Context) string {
	var b strings.Builder
	line := func(format string, args ...any) { fmt.Fprintf(&b, format+"\n", args...) }
	line("Milli %s (%s)", d.about.Version, d.about.BuildLine())
	line("Go %s, %s/%s", runtime.Version(), runtime.GOOS, runtime.GOARCH)
	line("System: %s, kernel %s", osName(), kernel())
	runs := "in a terminal"
	if d.inService {
		runs = "as the service (systemd)"
	}
	limits := "polling /proc (no cgroups: memory limits are checked every few ms)"
	if d.cgroups() {
		limits = "cgroups v2"
	}
	line("Runs %s; memory limits by %s", runs, limits)
	if p := d.problem(); p != "" {
		line("Settings: %s", p)
	}
	line("")
	line("Languages:")
	for _, l := range d.languages(ctx) {
		found := "not found"
		if l.Available {
			found = l.Version
		}
		line("  %s: %s", l.ID, found)
	}
	line("")
	recent := d.recent.Lines()
	if len(recent) == 0 {
		line("No warnings or errors since Milli started.")
	} else {
		line("Latest warnings and errors:")
		for _, l := range recent {
			line("  %s", l)
		}
	}
	return b.String()
}

// osName is the distribution's name (/etc/os-release), or the OS.
func osName() string {
	data, err := os.ReadFile("/etc/os-release")
	if err == nil {
		for l := range strings.SplitSeq(string(data), "\n") {
			if v, ok := strings.CutPrefix(l, "PRETTY_NAME="); ok {
				return strings.Trim(v, `"`)
			}
		}
	}
	return runtime.GOOS
}

func kernel() string {
	var u syscall.Utsname
	if syscall.Uname(&u) != nil {
		return "?"
	}
	var b strings.Builder
	for _, c := range u.Release {
		if c == 0 {
			break
		}
		b.WriteByte(byte(c))
	}
	return b.String()
}
