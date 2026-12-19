package git

import (
	"testing"
	"time"
)

// The timer's look waits by how long the last one took: never more than 1/costShare of
// the time spent on git status.
func TestLookAgain(t *testing.T) {
	for _, c := range []struct {
		took, since time.Duration
		want        bool
	}{
		{10 * time.Millisecond, 5 * time.Second, true},
		{500 * time.Millisecond, 5 * time.Second, false},
		{500 * time.Millisecond, 10 * time.Second, true},
		{3 * time.Second, 30 * time.Second, false},
		{3 * time.Second, time.Minute, true},
	} {
		if got := lookAgain(c.took, c.since); got != c.want {
			t.Errorf("took %s, %s since: %v, want %v", c.took, c.since, got, c.want)
		}
	}
}
