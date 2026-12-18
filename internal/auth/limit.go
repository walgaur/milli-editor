package auth

import (
	"errors"
	"fmt"
	"sync"
	"time"
)

// Checking a password is slow on purpose (the hash), which makes it a way to keep the
// machine busy, and every check is a guess. So password checks are limited: a few at a
// time, and an address that keeps getting the password wrong waits longer each time.
const (
	maxChecks     = 2               // password checks at once
	checkWait     = 3 * time.Second // how long an attempt waits for its turn
	freeFailures  = 5               // wrong passwords from one address before it has to wait
	firstDelay    = time.Second     // then 1 s, 2 s, 4 s, … for each further one
	maxDelay      = 5 * time.Minute
	forgetAfter   = 15 * time.Minute // without a wrong password, an address starts over
	maxRemembered = 10_000           // addresses kept at most
)

// ErrTooManyAttempts: too many sign-in attempts (from this address, or at once). The error
// SignIn returns is a *TooManyAttemptsError, which says when to try again.
var ErrTooManyAttempts = errors.New("too many sign-in attempts")

// TooManyAttemptsError is ErrTooManyAttempts with when to try again.
type TooManyAttemptsError struct {
	RetryAfter time.Duration
}

func (e *TooManyAttemptsError) Error() string {
	return fmt.Sprintf("too many sign-in attempts: try again in %s", e.RetryAfter.Round(time.Second))
}

func (e *TooManyAttemptsError) Is(target error) bool { return target == ErrTooManyAttempts }

// limiter limits password checks (Sessions.SignIn).
type limiter struct {
	turns    chan struct{}
	turnWait time.Duration // checkWait (shorter in tests)

	mu    sync.Mutex
	wrong map[string]*wrongPasswords // by address
}

type wrongPasswords struct {
	count int
	last  time.Time // the last wrong password
	until time.Time // no check before this
}

func newLimiter() *limiter {
	return &limiter{turns: make(chan struct{}, maxChecks), turnWait: checkWait, wrong: map[string]*wrongPasswords{}}
}

// wait is how long ip must wait before its next try (0: it may try now).
func (l *limiter) wait(ip string, now time.Time) time.Duration {
	l.mu.Lock()
	defer l.mu.Unlock()
	w := l.wrong[ip]
	if w == nil {
		return 0
	}
	if now.Sub(w.last) > forgetAfter {
		delete(l.wrong, ip)
		return 0
	}
	return max(w.until.Sub(now), 0)
}

// failed records a wrong password from ip.
func (l *limiter) failed(ip string, now time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	w := l.wrong[ip]
	if w == nil || now.Sub(w.last) > forgetAfter {
		if len(l.wrong) >= maxRemembered {
			l.forgetOldLocked(now)
		}
		w = &wrongPasswords{}
		l.wrong[ip] = w
	}
	w.count++
	w.last = now
	if extra := w.count - freeFailures; extra > 0 {
		delay := maxDelay
		if extra <= 20 { // 1 s << 20 is far past maxDelay
			delay = min(firstDelay<<(extra-1), maxDelay)
		}
		w.until = now.Add(delay)
	}
}

// succeeded forgets ip's wrong passwords.
func (l *limiter) succeeded(ip string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.wrong, ip)
}

// forgetOldLocked drops addresses whose last wrong password is old; when that isn't enough
// (very many addresses at once), all of them.
func (l *limiter) forgetOldLocked(now time.Time) {
	for ip, w := range l.wrong {
		if now.Sub(w.last) > forgetAfter {
			delete(l.wrong, ip)
		}
	}
	if len(l.wrong) >= maxRemembered {
		clear(l.wrong)
	}
}

// turn waits up to turnWait for a password check's turn; release gives it back.
func (l *limiter) turn() (release func(), ok bool) {
	select {
	case l.turns <- struct{}{}:
	default:
		t := time.NewTimer(l.turnWait)
		defer t.Stop()
		select {
		case l.turns <- struct{}{}:
		case <-t.C:
			return nil, false
		}
	}
	return func() { <-l.turns }, true
}
