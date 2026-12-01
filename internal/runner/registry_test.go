package runner

import (
	"errors"
	"testing"
)

func TestAdmitLimits(t *testing.T) {
	r := &Runner{}
	var releases []func()
	for range MaxRunsPerClient {
		rel, err := r.Admit("a")
		if err != nil {
			t.Fatal(err)
		}
		releases = append(releases, rel)
	}
	if _, err := r.Admit("a"); !errors.Is(err, ErrTooManyClientRuns) {
		t.Fatalf("8th run in a tab: %v", err)
	}
	releases[0]()
	releases[0]() // idempotent
	rel, err := r.Admit("a")
	if err != nil {
		t.Fatalf("after one ended: %v", err)
	}
	releases[0] = rel

	// The server-wide cap counts every tab.
	for i := MaxRunsPerClient; i < MaxRuns; i++ {
		rel, err := r.Admit("tab" + string(rune('b'+i/MaxRunsPerClient)))
		if err != nil {
			t.Fatalf("run %d: %v", i+1, err)
		}
		releases = append(releases, rel)
	}
	if _, err := r.Admit("z"); !errors.Is(err, ErrTooManyRuns) {
		t.Fatalf("21st run: %v", err)
	}
	for _, rel := range releases {
		rel()
	}
	if r.reg.total != 0 || len(r.reg.admitted) != 0 {
		t.Fatalf("leaked: total=%d admitted=%v", r.reg.total, r.reg.admitted)
	}
}
