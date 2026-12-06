// Package pubsub hands the latest value of something (the runs in progress, a sample of
// the machine's use) to whoever subscribes, and runs the code producing the values only
// while anyone is subscribed.
package pubsub

import (
	"context"
	"sync"
)

// Latest broadcasts the latest value of T. A subscriber that hasn't read the previous
// value gets the newer one instead (values are snapshots, so only the latest matters).
type Latest[T any] struct {
	// produce runs while there are subscribers, publishing values until ctx ends.
	produce func(ctx context.Context, publish func(T))

	mu   sync.Mutex
	subs map[chan T]struct{}
	last *T
	gen  int                // which run of produce may publish (an old one may still be ending)
	stop context.CancelFunc // ends the current run of produce; nil while nobody listens
}

// New returns a Latest whose values come from produce. produce starts when the first
// subscriber arrives and its context ends when the last one leaves.
func New[T any](produce func(ctx context.Context, publish func(T))) *Latest[T] {
	return &Latest[T]{produce: produce, subs: map[chan T]struct{}{}}
}

// Subscribe returns a channel receiving the latest value right away (if there is one)
// and every new one, and a function to unsubscribe (safe to call more than once).
func (l *Latest[T]) Subscribe() (<-chan T, func()) {
	ch := make(chan T, 1)
	l.mu.Lock()
	l.subs[ch] = struct{}{}
	if l.stop == nil {
		ctx, cancel := context.WithCancel(context.Background())
		l.gen++
		l.stop = cancel
		l.last = nil // stale: produced before the last subscriber left
		go l.produce(ctx, l.publisher(l.gen))
	} else if l.last != nil {
		ch <- *l.last
	}
	l.mu.Unlock()

	var once sync.Once
	return ch, func() {
		once.Do(func() {
			l.mu.Lock()
			defer l.mu.Unlock()
			delete(l.subs, ch)
			if len(l.subs) == 0 && l.stop != nil {
				l.stop()
				l.stop = nil
			}
		})
	}
}

// Last returns the latest value while anyone is subscribed.
func (l *Latest[T]) Last() (T, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.stop == nil || l.last == nil {
		var zero T
		return zero, false
	}
	return *l.last, true
}

// publisher is the publish function of one run of produce: once that run is replaced,
// what it publishes is dropped.
func (l *Latest[T]) publisher(gen int) func(T) {
	return func(v T) {
		l.mu.Lock()
		defer l.mu.Unlock()
		if gen != l.gen || l.stop == nil {
			return
		}
		l.last = &v
		for ch := range l.subs {
			select {
			case <-ch: // drop the value it hasn't read
			default:
			}
			ch <- v
		}
	}
}
