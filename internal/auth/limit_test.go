package auth

import (
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// failed records a wrong password from ip, even while it should wait.
func failed(l *limiter, ip string, now time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.failedLocked(limitKey(ip), now)
}

// Wrong passwords from one address: the first few are free, then each makes it wait twice
// as long, up to maxDelay; a right one, or a quiet spell, starts it over.
func TestLimiterWrongPasswords(t *testing.T) {
	l := newLimiter()
	now := time.Unix(1_000_000, 0)
	for range freeFailures {
		failed(l, "a", now)
		if w := l.wait("a", now); w != 0 {
			t.Fatalf("within the free ones: wait %s", w)
		}
	}
	for i, want := range []time.Duration{time.Second, 2 * time.Second, 4 * time.Second, 8 * time.Second} {
		failed(l, "a", now)
		if w := l.wait("a", now); w != want {
			t.Errorf("wrong #%d past the free ones: wait %s, want %s", i+1, w, want)
		}
	}
	if w := l.wait("b", now); w != 0 {
		t.Errorf("another address waits %s", w)
	}
	for range 30 {
		failed(l, "a", now)
	}
	if w := l.wait("a", now); w != maxDelay {
		t.Errorf("many wrong: wait %s, want %s", w, maxDelay)
	}
	if w := l.wait("a", now.Add(time.Minute)); w != maxDelay-time.Minute {
		t.Errorf("a minute on: wait %s", w)
	}
	if w := l.wait("a", now.Add(forgetAfter+time.Second)); w != 0 {
		t.Errorf("after a quiet spell: wait %s", w)
	}
	for range freeFailures + 3 {
		failed(l, "c", now)
	}
	l.succeeded("c")
	if w := l.wait("c", now); w != 0 {
		t.Errorf("after the right password: wait %s", w)
	}
}

// The list of addresses can't grow without end.
func TestLimiterForgets(t *testing.T) {
	l := newLimiter()
	now := time.Unix(1_000_000, 0)
	for i := range maxRemembered + 10 {
		failed(l, fmt.Sprint(i), now)
	}
	if n := len(l.wrong); n > maxRemembered {
		t.Errorf("%d addresses kept", n)
	}
}

// A few checks at a time; one more waits for a turn, and gives up after turnWait.
func TestLimiterTurns(t *testing.T) {
	l := newLimiter()
	l.turnWait = 50 * time.Millisecond
	var releases []func()
	for range maxChecks {
		release, ok := l.turn()
		if !ok {
			t.Fatal("no turn while there are free ones")
		}
		releases = append(releases, release)
	}
	if _, ok := l.turn(); ok {
		t.Fatal("a turn beyond maxChecks")
	}
	go func() { time.Sleep(10 * time.Millisecond); releases[0]() }()
	if release, ok := l.turn(); !ok {
		t.Fatal("no turn after one was given back")
	} else {
		release()
	}
}

// SignIn: wrong passwords past the free ones are answered "too many" without a check, and
// the right one gets in once the wait is over.
func TestSignInLimited(t *testing.T) {
	s := storeIn(t)
	setUp(t, s)
	c := &clock{t: time.Unix(1_000_000, 0)}
	ss := newTestSessions(t, s, c, time.Minute)
	for range freeFailures + 1 {
		if _, err := ss.SignIn("wrong", "203.0.113.9", ""); !errors.Is(err, ErrWrongSignIn) {
			t.Fatalf("wrong password: %v", err)
		}
	}
	_, err := ss.SignIn(testPassword, "203.0.113.9", "")
	var tooMany *TooManyAttemptsError
	if !errors.As(err, &tooMany) || !errors.Is(err, ErrTooManyAttempts) || tooMany.RetryAfter != time.Second {
		t.Fatalf("right password while waiting: %v", err)
	}
	ss.LogOut(signInNow(t, ss, testPassword, "198.51.100.1")) // another address isn't held up
	c.add(time.Second)
	signInNow(t, ss, testPassword, "203.0.113.9")
}

// Wrong passwords sent all at once get no more checks than the same ones in a row.
func TestSignInLimitedAtOnce(t *testing.T) {
	s := storeIn(t)
	setUp(t, s)
	ss := newTestSessions(t, s, &clock{t: time.Unix(1_000_000, 0)}, time.Minute)
	var checked, refused atomic.Int32
	var wg sync.WaitGroup
	for range 60 {
		wg.Go(func() {
			switch _, err := ss.SignIn("wrong", "203.0.113.9", ""); {
			case errors.Is(err, ErrWrongSignIn):
				checked.Add(1)
			case errors.Is(err, ErrTooManyAttempts):
				refused.Add(1)
			default:
				t.Errorf("sign-in: %v", err)
			}
		})
	}
	wg.Wait()
	if checked.Load() != freeFailures+1 || refused.Load() != 60-freeFailures-1 {
		t.Fatalf("%d passwords checked, %d refused", checked.Load(), refused.Load())
	}
}

// One IPv6 connection has a whole /64 of addresses: they count as one. IPv4 addresses, also
// written as IPv6, count each by itself.
func TestLimiterIPv6(t *testing.T) {
	now := time.Unix(1_000_000, 0)
	for _, c := range []struct {
		wrong, next string
		waits       bool
	}{
		{"2001:db8:1:2::1", "2001:db8:1:2:aaaa:bbbb:cccc:dddd", true},
		{"2001:db8:1:2::1", "2001:db8:1:3::1", false},
		{"fe80::1%eth0", "fe80::2%eth0", true},
		{"203.0.113.9", "203.0.113.10", false},
		{"203.0.113.9", "::ffff:203.0.113.9", true},
		{"::ffff:203.0.113.9", "::ffff:203.0.113.10", false},
	} {
		l := newLimiter()
		for range freeFailures + 1 {
			failed(l, c.wrong, now)
		}
		if waits := l.wait(c.next, now) > 0; waits != c.waits {
			t.Errorf("after wrong passwords from %s, %s waits: %t", c.wrong, c.next, waits)
		}
		l.succeeded(c.next)
		if waits := l.wait(c.wrong, now) > 0; waits == c.waits {
			t.Errorf("after the right password from %s, %s waits: %t", c.next, c.wrong, waits)
		}
	}
}
