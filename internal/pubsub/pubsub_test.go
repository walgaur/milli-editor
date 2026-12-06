package pubsub

import (
	"context"
	"sync/atomic"
	"testing"
	"time"
)

func TestLatest(t *testing.T) {
	var running atomic.Int32
	values := make(chan int)
	l := New(func(ctx context.Context, publish func(int)) {
		running.Add(1)
		defer running.Add(-1)
		for {
			select {
			case <-ctx.Done():
				return
			case v := <-values:
				publish(v)
			}
		}
	})
	if _, ok := l.Last(); ok {
		t.Fatal("a value before anyone subscribed")
	}
	a, unsubA := l.Subscribe()
	values <- 1
	values <- 2 // a hasn't read 1: it gets 2 instead
	for v, _ := l.Last(); v != 2; v, _ = l.Last() {
		time.Sleep(time.Millisecond) // until 2 is published
	}
	if got := <-a; got != 2 {
		t.Fatalf("a got %d, want the latest", got)
	}
	b, unsubB := l.Subscribe()
	if got := <-b; got != 2 {
		t.Fatalf("a new subscriber got %d, want the latest", got)
	}
	unsubA()
	unsubA() // safe twice
	unsubB()
	deadline := time.Now().Add(time.Second)
	for running.Load() != 0 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if running.Load() != 0 {
		t.Fatal("the producer kept running with nobody subscribed")
	}
	if _, ok := l.Last(); ok {
		t.Fatal("a value kept with nobody subscribed")
	}
}

// A producer that was replaced (everyone left and someone came back) can't publish.
func TestOldProducerIsIgnored(t *testing.T) {
	publishers := make(chan func(int), 2)
	l := New(func(ctx context.Context, publish func(int)) {
		publishers <- publish
		<-ctx.Done()
	})
	_, unsub := l.Subscribe()
	old := <-publishers
	unsub()
	ch, unsub2 := l.Subscribe()
	defer unsub2()
	current := <-publishers
	old(1)
	current(2)
	if got := <-ch; got != 2 {
		t.Fatalf("got %d from the old producer", got)
	}
}
