package toolchain

import (
	"context"
	"errors"
	"reflect"
	"testing"
	"time"

	"milli/internal/language"
)

func TestPlan(t *testing.T) {
	def := language.Definition{
		ID: "cpp", Name: "C++",
		Install: []language.InstallRecipe{
			{Manager: "dnf", Command: []string{"dnf", "install", "-y", "gcc-c++"}},
			{Manager: "apt", Command: []string{"apt-get", "install", "-y", "g++"}},
			{Manager: "xcode", Command: []string{"xcode-select", "--install"}},
			{Manager: "winget", Command: []string{"winget", "install", "x"}},
		},
	}
	tests := []struct {
		name    string
		goos    string
		have    []string
		root    bool
		want    []string
		wantErr bool
	}{
		{"fedora", "linux", []string{"dnf"}, false, []string{"sudo", "dnf", "install", "-y", "gcc-c++"}, false},
		{"debian", "linux", []string{"apt-get"}, false, []string{"sudo", "apt-get", "install", "-y", "g++"}, false},
		{"root no sudo", "linux", []string{"apt-get"}, true, []string{"apt-get", "install", "-y", "g++"}, false},
		{"arch without recipe", "linux", []string{"pacman"}, false, nil, true},
		{"mac xcode", "darwin", []string{"brew", "xcode-select"}, false, []string{"xcode-select", "--install"}, false},
		{"windows", "windows", []string{"winget"}, false, []string{"winget", "install", "x"}, false},
		{"nothing", "windows", nil, false, nil, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			p := &Planner{
				goos: tt.goos,
				lookPath: func(bin string) (string, error) {
					for _, h := range tt.have {
						if h == bin {
							return "/usr/bin/" + bin, nil
						}
					}
					return "", errors.New("not found")
				},
				isRoot: func() bool { return tt.root },
			}
			plan, err := p.Plan(def)
			if (err != nil) != tt.wantErr {
				t.Fatalf("Plan err = %v, wantErr %v", err, tt.wantErr)
			}
			if !tt.wantErr && !reflect.DeepEqual(plan.Command, tt.want) {
				t.Fatalf("Plan = %q, want %q", plan.Command, tt.want)
			}
		})
	}
}

func TestDetectMissingAndCache(t *testing.T) {
	d := NewDetector(time.Minute)
	def := language.Definition{ID: "nope", Detect: []language.Candidate{
		{Command: []string{"milli-definitely-not-installed-xyz"}, VersionArgs: []string{"--version"}},
		{Command: []string{"also-missing"}, OS: []string{"plan9"}},
	}}
	if st := d.Detect(context.Background(), def); st.Available {
		t.Fatalf("expected unavailable, got %+v", st)
	}
	if _, ok := d.cache["nope"]; !ok {
		t.Fatal("result not cached")
	}
}
