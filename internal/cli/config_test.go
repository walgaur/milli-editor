package cli

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/pelletier/go-toml/v2"

	"milli/internal/about"
	"milli/internal/language"
)

// runCLI runs milli with args against a temporary config folder.
func runCLI(t *testing.T, args ...string) (string, error) {
	t.Helper()
	a := &app{about: about.Info(about.Build{Version: "test"}), langs: language.MustDefault()}
	root := a.rootCmd()
	var out bytes.Buffer
	root.SetOut(&out)
	root.SetErr(&out)
	root.SetArgs(args)
	err := root.Execute()
	return out.String(), err
}

func readConfigFile(t *testing.T, dir string) map[string]any {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(dir, "milli", "config.toml"))
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	if err := toml.Unmarshal(data, &m); err != nil {
		t.Fatal(err)
	}
	return m
}

func TestConfigSetShowUnset(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", dir)

	out, err := runCLI(t, "config")
	if err != nil || !strings.Contains(out, "port        7070") || !strings.Contains(out, "127.0.0.1  (this machine only)") {
		t.Fatalf("defaults: %v\n%s", err, out)
	}

	if out, err = runCLI(t, "config", "set", "host", "0.0.0.0"); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out, "reachable from other machines") || !strings.Contains(out, "firewall") {
		t.Errorf("set host output:\n%s", out)
	}
	if _, err := runCLI(t, "config", "set", "port", "8080"); err != nil {
		t.Fatal(err)
	}
	if _, err := runCLI(t, "config", "set", "publicURL", "https://Milli.Example.com/"); err != nil {
		t.Fatal(err)
	}
	m := readConfigFile(t, dir)
	if m["host"] != "0.0.0.0" || m["port"] != int64(8080) || m["public_url"] != "https://milli.example.com" {
		t.Fatalf("config.toml = %v", m)
	}

	if _, err := runCLI(t, "config", "unset", "host"); err != nil {
		t.Fatal(err)
	}
	if _, err := runCLI(t, "config", "unset", "public-url"); err != nil {
		t.Fatal(err)
	}
	m = readConfigFile(t, dir)
	if _, ok := m["host"]; ok {
		t.Errorf("host should be gone after unset: %v", m)
	}
	if _, ok := m["public_url"]; ok {
		t.Errorf("public_url should be gone after unset: %v", m)
	}
	if m["port"] != int64(8080) {
		t.Errorf("port should be kept: %v", m)
	}
}

// Setting what's already set, or unsetting what isn't, changes nothing, so a running Milli
// isn't restarted (that would stop its programs).
func TestConfigUnchangedDoesNothing(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	for _, args := range [][]string{{"config", "set", "port", "7070"}, {"config", "unset", "public-url"}, {"config", "set", "host", "127.0.0.1"}} {
		out, err := runCLI(t, args...)
		if err != nil || !strings.Contains(out, "(unchanged)") {
			t.Errorf("%v: %v\n%s", args, err, out)
		}
	}
	if out, err := runCLI(t, "config", "set", "port", "8080"); err != nil || strings.Contains(out, "unchanged") {
		t.Errorf("a change: %v\n%s", err, out)
	}
}

func TestConfigRejectsBadValues(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", dir)
	if _, err := runCLI(t, "config", "set", "port", "8080"); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"config", "set", "port", "99999"},
		{"config", "set", "port", "abc"},
		{"config", "set", "host", "my server"},
		{"config", "set", "public-url", "milli.example.com"},
		{"config", "set", "public-url", "https://example.com/milli"},
		{"config", "set", "colour", "blue"},
		{"config", "unset", "colour"},
	} {
		if _, err := runCLI(t, args...); err == nil {
			t.Errorf("%v: want an error", args)
		}
	}
	// A refused value leaves the file as it was.
	if m := readConfigFile(t, dir); m["port"] != int64(8080) || len(m) != 1 {
		t.Errorf("config.toml changed by a bad value: %v", m)
	}
}

func TestConfigHostDefaultStaysMinimal(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", dir)
	if _, err := runCLI(t, "config", "set", "host", "127.0.0.1"); err != nil {
		t.Fatal(err)
	}
	if m := readConfigFile(t, dir); m["host"] != nil {
		t.Errorf("the default host shouldn't be written out: %v", m)
	}
}
