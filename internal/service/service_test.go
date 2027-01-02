package service

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestUnit(t *testing.T) {
	got := Unit("/home/me/bin/milli", "/usr/local/bin:/usr/bin")
	want := `[Unit]
Description=Milli (code editor and runner on localhost)
ConditionFileIsExecutable=/home/me/bin/milli

[Service]
ExecStart=/home/me/bin/milli serve
Environment=PATH=/usr/local/bin:/usr/bin
Restart=on-failure
Delegate=yes
KillMode=mixed

[Install]
WantedBy=default.target
`
	if got != want {
		t.Fatalf("unit:\n%s\nwant:\n%s", got, want)
	}
	// Spaces are quoted, but not in the condition (systemd would take the quotes as its path).
	if got := Unit("/home/me/my apps/milli", ""); !strings.Contains(got, "ConditionFileIsExecutable=/home/me/my apps/milli\n") || !strings.Contains(got, `ExecStart="/home/me/my apps/milli" serve`) || strings.Contains(got, "Environment") {
		t.Fatalf("quoted unit:\n%s", got)
	}
	// systemd's specifiers (%) and variables ($ in ExecStart) are escaped.
	got = Unit("/home/me/100%/$HOME/milli", "/opt/50%/bin")
	if !strings.Contains(got, "ConditionFileIsExecutable=/home/me/100%%/$HOME/milli\n") ||
		!strings.Contains(got, "ExecStart=/home/me/100%%/$$HOME/milli serve\n") || !strings.Contains(got, "Environment=PATH=/opt/50%%/bin\n") {
		t.Fatalf("escaped unit:\n%s", got)
	}
}

func TestParseActive(t *testing.T) {
	for in, want := range map[string]State{
		"active": Running, "inactive": Stopped, "failed": Stopped,
		"activating": Starting, "deactivating": Stopping, "": Unknown, "maintenance": Unknown,
	} {
		if got := parseActive(in); got != want {
			t.Errorf("parseActive(%q) = %s, want %s", in, got, want)
		}
	}
	if !Starting.Active() || Stopped.Active() || !Stopped.Installed() || NotInstalled.Installed() {
		t.Error("Active/Installed")
	}
}

// An up-to-date unit is left alone; an older one is rewritten with the PATH it recorded,
// and lines of your own move to a drop-in.
func TestRefreshed(t *testing.T) {
	exe := "/usr/bin/milli"
	path := "/home/u/bin:/usr/bin:/opt/x 1/100%"
	current := Unit(exe, path)
	if got, kept := refreshed(current, exe); got != current || len(kept) != 0 {
		t.Fatalf("an up-to-date unit changed:\n%s\nkept %v", got, kept)
	}
	if recordedPath(current) != path {
		t.Fatalf("recorded PATH = %q", recordedPath(current))
	}

	// Before Delegate=yes and KillMode=mixed, with a TMPDIR and a Nice= of the user's.
	old := "[Unit]\nDescription=Milli\n\n[Service]\nExecStart=/usr/bin/milli serve\nEnvironment=\"PATH=/usr/bin:/bin\"\n" +
		"Environment=TMPDIR=/home/u/milli-tmp\nNice=5\nRestart=on-failure\n\n[Install]\nWantedBy=default.target\n"
	got, kept := refreshed(old, exe)
	if got != Unit(exe, "/usr/bin:/bin") || !strings.Contains(got, "Delegate=yes") {
		t.Fatalf("refreshed:\n%s", got)
	}
	if want := []string{"Environment=TMPDIR=/home/u/milli-tmp", "Nice=5"}; !slices.Equal(kept["[Service]"], want) || len(kept) != 1 {
		t.Fatalf("kept %v", kept)
	}

	// It runs differently, so it's restarted; a unit that only lacks the condition isn't.
	if !runsOtherwise(old, got) {
		t.Error("an old [Service] needs no restart")
	}
	bare := strings.Replace(current, "ConditionFileIsExecutable="+exe+"\n", "", 1)
	if got, kept := refreshed(bare, exe); bare == current || got != current || len(kept) != 0 || runsOtherwise(bare, got) {
		t.Errorf("a unit without the condition: kept %v, restart %v\n%s", kept, runsOtherwise(bare, got), got)
	}

	// Lines Milli writes that were changed by hand are named; a program elsewhere isn't one.
	if changed := changedLines(old, got); len(changed) != 0 {
		t.Errorf("an old unit nobody changed: %q", changed)
	}
	edited := strings.NewReplacer("/usr/bin/milli serve", "/opt/milli serve --port 8080", "Restart=on-failure", "Restart=always").Replace(current)
	if changed := changedLines(edited, current); !slices.Equal(changed, []string{"ExecStart=/opt/milli serve --port 8080", "Restart=always"}) {
		t.Errorf("changed by hand: %q", changed)
	}

	// The drop-in gets them once, however often it's kept.
	unitFile := filepath.Join(t.TempDir(), "milli.service")
	for range 2 {
		if err := keep(unitFile, kept); err != nil {
			t.Fatal(err)
		}
	}
	data, _ := os.ReadFile(filepath.Join(unitFile+".d", keptDropIn))
	if strings.Count(string(data), "Nice=5") != 1 || !strings.Contains(string(data), "[Service]\nEnvironment=TMPDIR=/home/u/milli-tmp\nNice=5\n") {
		t.Fatalf("drop-in:\n%s", data)
	}
}
