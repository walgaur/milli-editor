package service

import (
	"strings"
	"testing"
)

func TestUnit(t *testing.T) {
	got := Unit("/home/me/bin/milli", "/usr/local/bin:/usr/bin")
	want := `[Unit]
Description=Milli (code editor and runner on localhost)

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
	// Spaces are quoted.
	if got := Unit("/home/me/my apps/milli", ""); !strings.Contains(got, `ExecStart="/home/me/my apps/milli" serve`) || strings.Contains(got, "Environment") {
		t.Fatalf("quoted unit:\n%s", got)
	}
	// systemd's specifiers (%) and variables ($ in ExecStart) are escaped.
	got = Unit("/home/me/100%/$HOME/milli", "/opt/50%/bin")
	if !strings.Contains(got, "ExecStart=/home/me/100%%/$$HOME/milli serve\n") || !strings.Contains(got, "Environment=PATH=/opt/50%%/bin\n") {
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
