package testenv

import "testing"

func TestRequired(t *testing.T) {
	for env, want := range map[string]map[string]bool{
		"":                  {"c": false, "cgroups": false},
		"c, cgroups":        {"c": true, "cgroups": true, "java": false},
		"all":               {"c": true, "git": true},
		"all,-cgroups":      {"c": true, "cgroups": false},
		"all, -cgroups, -c": {"c": false, "java": true},
	} {
		t.Setenv("MILLI_TEST_REQUIRE", env)
		for name, w := range want {
			if got := Required(name); got != w {
				t.Errorf("MILLI_TEST_REQUIRE=%q: %s required = %v", env, name, got)
			}
		}
	}
}
