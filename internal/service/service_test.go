package service

import (
	"strings"
	"testing"
)

func TestUnit(t *testing.T) {
	got := Unit("/home/me/bin/milli", "/usr/local/bin:/usr/bin")
	want := `[Unit]
Description=Milli editor (code editor and runner on localhost)

[Service]
ExecStart=/home/me/bin/milli serve
Environment=PATH=/usr/local/bin:/usr/bin
Restart=on-failure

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
}
