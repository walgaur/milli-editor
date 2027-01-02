package service

import (
	"bufio"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"milli/internal/fsutil"
)

// A newer Milli may need settings an older unit lacks (Delegate=yes once did), and
// `milli service install` is run once. So the service checks its unit at each start
// (Refresh) and rewrites it when it's out of date, keeping the PATH it recorded.
//
// Your own settings for the service belong in a drop-in (`systemctl --user edit milli`),
// which Milli never touches. Lines added to milli.service itself (as an older guide said
// to) are moved to one, keptDropIn, before the unit is rewritten. Lines Milli writes itself
// are written anew: a change made to one is lost, and the caller is told which.

// keptDropIn holds the lines moved out of milli.service.
const keptDropIn = "50-kept-from-unit.conf"

// InService reports whether this process is the milli service: systemd's main process
// for it. Being in its cgroup isn't enough: a `milli serve` started from a shell in
// Milli's own terminal is in it too, and must not touch the service.
func InService() bool {
	data, err := os.ReadFile("/proc/self/cgroup")
	if err != nil || !strings.Contains(string(data), "/"+unitName) {
		return false // the cheap check first: not even in its cgroup
	}
	out, err := exec.Command("systemctl", "--user", "show", "--property=MainPID", "--value", unitName).Output()
	return err == nil && strings.TrimSpace(string(out)) == strconv.Itoa(os.Getpid())
}

// Refresh brings the installed unit up to date with this Milli; restart tells whether the
// service must be restarted for that to apply: when how it runs changed ([Service]). The
// rest only matters to its next start, and a restart deletes the temporary files. A unit
// that isn't installed is left alone. replaced are the lines changed by hand that it
// replaced.
func Refresh() (restart bool, replaced []string, err error) {
	path, err := installedUnit()
	if err != nil {
		return false, nil, nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return false, nil, err
	}
	exe, err := Executable()
	if err != nil {
		return false, nil, err
	}
	want, kept := refreshed(string(data), exe)
	if want == string(data) {
		return false, nil, nil
	}
	if len(kept) > 0 {
		if err := keep(path, kept); err != nil {
			return false, nil, err
		}
	}
	if err := fsutil.WriteThrough(path, []byte(want), 0o644); err != nil {
		return false, nil, fmt.Errorf("write %s: %w", path, err)
	}
	return runsOtherwise(string(data), want), changedLines(string(data), want), systemctl("daemon-reload")
}

// changedLines are the lines of an old unit that the new one has differently because someone
// changed them. Another path to the program isn't that, nor another PATH.
func changedLines(old, unit string) []string {
	now := sectionLines(unit)
	var out []string
	for _, l := range sectionLines(old) {
		ours := slices.ContainsFunc(now, func(n unitLine) bool { return n.section == l.section && n.key == l.key })
		switch {
		case !ours || slices.Contains(now, l): // kept elsewhere, or the same
		case l.key == "Description" || l.key == "ConditionFileIsExecutable" || l.key == "Environment PATH":
		case l.key == "ExecStart" && strings.HasSuffix(l.text, " serve"):
		default:
			out = append(out, l.text)
		}
	}
	return out
}

// runsOtherwise reports whether two units run the service differently ([Service]).
func runsOtherwise(old, unit string) bool {
	how := func(unit string) []unitLine {
		return slices.DeleteFunc(sectionLines(unit), func(l unitLine) bool { return l.section != "[Service]" })
	}
	return !slices.Equal(how(old), how(unit))
}

// RestartLater asks systemd to restart the service, without waiting for it (it stops
// this process).
func RestartLater() error { return systemctl("restart", "--no-block", unitName) }

// refreshed is the unit this Milli writes for exe, with the PATH the old unit recorded,
// and the old unit's own lines (by section) that Milli doesn't write.
func refreshed(old, exe string) (unit string, kept map[string][]string) {
	unit = Unit(exe, recordedPath(old))
	ours := map[string]bool{}
	for _, line := range sectionLines(unit) {
		ours[line.section+" "+line.key] = true
	}
	kept = map[string][]string{}
	for _, line := range sectionLines(old) {
		if !ours[line.section+" "+line.key] {
			kept[line.section] = append(kept[line.section], line.text)
		}
	}
	return unit, kept
}

type unitLine struct{ section, key, text string }

// sectionLines lists a unit's settings: each with its section and key ("Environment"
// lines by the variable they set, so PATH is Milli's and TMPDIR yours).
func sectionLines(unit string) []unitLine {
	var out []unitLine
	section := ""
	sc := bufio.NewScanner(strings.NewReader(unit))
	for sc.Scan() {
		text := strings.TrimSpace(sc.Text())
		switch {
		case text == "" || strings.HasPrefix(text, "#") || strings.HasPrefix(text, ";"):
		case strings.HasPrefix(text, "[") && strings.HasSuffix(text, "]"):
			section = text
		default:
			key, value, _ := strings.Cut(text, "=")
			if key == "Environment" {
				if v, err := strconv.Unquote(value); err == nil {
					value = v
				}
				name, _, _ := strings.Cut(value, "=")
				key += " " + name
			}
			out = append(out, unitLine{section: section, key: key, text: text})
		}
	}
	return out
}

// recordedPath is the PATH a unit records ("" for none).
func recordedPath(unit string) string {
	for _, line := range sectionLines(unit) {
		if line.section == "[Service]" && line.key == "Environment PATH" {
			_, value, _ := strings.Cut(line.text, "=")
			if v, err := strconv.Unquote(value); err == nil {
				value = v
			}
			path := strings.TrimPrefix(value, "PATH=")
			return strings.ReplaceAll(path, "%%", "%")
		}
	}
	return ""
}

// keep adds lines to the drop-in kept for them (ones already there aren't repeated).
func keep(unitPath string, kept map[string][]string) error {
	dir := unitPath + ".d"
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("create %s: %w", dir, err)
	}
	file := filepath.Join(dir, keptDropIn)
	old, _ := os.ReadFile(file)
	text := string(old)
	if text == "" {
		text = "# Your settings for the milli service, moved here from milli.service when Milli\n" +
			"# updated it. Milli never changes this file; `systemctl --user edit milli` adds more.\n"
	}
	sections := make([]string, 0, len(kept))
	for s := range kept {
		sections = append(sections, s)
	}
	slices.Sort(sections)
	for _, s := range sections {
		var add []string
		for _, l := range kept[s] {
			if !strings.Contains(text, "\n"+l+"\n") {
				add = append(add, l)
			}
		}
		if len(add) > 0 {
			text += "\n" + s + "\n" + strings.Join(add, "\n") + "\n"
		}
	}
	if err := fsutil.WriteThrough(file, []byte(text), 0o644); err != nil {
		return fmt.Errorf("write %s: %w", file, err)
	}
	return nil
}
