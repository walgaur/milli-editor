package about

import "testing"

func TestInfo(t *testing.T) {
	a := Info(Build{Version: "v0.0.4", Commit: "1a2b3c4d5e6f", Date: "2026-12-09T10:00:00Z", BuiltBy: "copr"})
	if a.Version != "v0.0.4" || a.Commit != "1a2b3c4" || a.Date != "2026-12-09" || a.BuiltBy != "Fedora COPR" {
		t.Fatalf("got %+v", a)
	}
	if a.Author == "" || a.Issues == "" || a.License != "MIT" {
		t.Fatalf("who and where missing: %+v", a)
	}
}

func TestInfoDefaults(t *testing.T) {
	a := Info(Build{Commit: "abc", Date: "2026-01-02"})
	if a.Version != "dev" || a.BuiltBy != "From source" || a.Commit != "abc" || a.Date != "2026-01-02" {
		t.Fatalf("got %+v", a)
	}
	if got := Info(Build{BuiltBy: "my distro"}).BuiltBy; got != "my distro" {
		t.Fatalf("an unknown builder should show as given, got %q", got)
	}
}
