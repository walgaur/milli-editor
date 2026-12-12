package cli

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"sync/atomic"
	"testing"
	"time"
)

func TestRestartWaitsUntilIdle(t *testing.T) {
	ctx, cancel := context.WithCancelCause(context.Background())
	defer cancel(nil)
	replaced := make(chan struct{})
	var running atomic.Bool
	running.Store(true) // a program is running
	go restartWhenUpdated(ctx, cancel, replaced, "/usr/bin/milli", func() bool { return !running.Load() },
		slog.New(slog.NewTextHandler(io.Discard, nil)))

	close(replaced)
	time.Sleep(50 * time.Millisecond)
	if ctx.Err() != nil {
		t.Fatal("restarted while a program was running")
	}
	running.Store(false)
	select {
	case <-ctx.Done():
	case <-time.After(idleEvery + time.Second):
		t.Fatal("didn't restart once nothing was running")
	}
	if !errors.Is(context.Cause(ctx), errUpdated) {
		t.Fatalf("cause = %v", context.Cause(ctx))
	}
	if _, ok := errors.AsType[*restartError](restartIfUpdated(ctx, "/usr/bin/milli", nil)); !ok {
		t.Fatal("serve wouldn't ask for a restart")
	}
}

func TestNoRestartWhenStopped(t *testing.T) {
	ctx, cancel := context.WithCancelCause(context.Background())
	cancel(nil) // Ctrl+C
	if err := restartIfUpdated(ctx, "/usr/bin/milli", nil); err != nil {
		t.Fatalf("a normal stop asked for %v", err)
	}
}

// After an upgrade, a Milli that was never set up keeps running (the new version would
// refuse to start) until `milli setup` has run.
func TestRestartWaitsForSetup(t *testing.T) {
	ctx, cancel := context.WithCancelCause(context.Background())
	defer cancel(nil)
	replaced := make(chan struct{})
	var setUp atomic.Bool
	go restartWhenReady(ctx, cancel, replaced, "/usr/bin/milli", nil, setUp.Load, slog.New(slog.NewTextHandler(io.Discard, nil)))
	close(replaced)
	time.Sleep(50 * time.Millisecond)
	if ctx.Err() != nil {
		t.Fatal("restarted before setup")
	}
	setUp.Store(true)
	select {
	case <-ctx.Done():
	case <-time.After(idleEvery + time.Second):
		t.Fatal("didn't restart once set up")
	}
}
