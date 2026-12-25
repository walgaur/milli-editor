package cli

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"syscall"
	"time"

	"milli/internal/instance"
)

// restartError ends serve or tray when it should start again in this process's place, with
// the same arguments (Execute does that): its program file was replaced (an upgrade, a new
// build), or `milli setup` / `milli config set` changed where it listens.
type restartError struct{ exe string }

func (e *restartError) Error() string {
	return "restarting milli"
}

// Why a command's context is cancelled to restart: a new version, or new settings.
var (
	errUpdated      = errors.New("updated")
	errReconfigured = errors.New("reconfigured")
)

// restartSignal asks a running server to restart with config.toml as it is now. SIGUSR1:
// SIGHUP comes when the terminal it runs in is closed, which must stop it.
const restartSignal = syscall.SIGUSR1

// listenForRestart starts catching restartSignal, first thing in serve: Go ignores a
// signal nobody asked for, and the CLI may send it as soon as the lock file has the
// process id, before Milli is ready. One caught early waits in the channel.
func listenForRestart() (<-chan os.Signal, func()) {
	ch := make(chan os.Signal, 1)
	signal.Notify(ch, restartSignal)
	return ch, func() { signal.Stop(ch) }
}

// restartOnSignal cancels ctx (with errReconfigured) when restartSignal arrives on signals
// (listenForRestart): the server restarts at once (programs running are stopped).
func restartOnSignal(ctx context.Context, cancel context.CancelCauseFunc, signals <-chan os.Signal, log *slog.Logger) {
	select {
	case <-ctx.Done():
	case <-signals:
		log.Info("the settings changed: restarting")
		cancel(errReconfigured)
	}
}

// restartRunning restarts this user's running Milli, if any, so it uses config.toml as it
// is now, and waits (a little) for it to be back. It says what happened on w.
func restartRunning(dir string, w io.Writer) {
	info, running := instance.Running(dir)
	if !running {
		return
	}
	if info.PID <= 0 || syscall.Kill(info.PID, restartSignal) != nil {
		fmt.Fprintln(w, "Milli is running: restart it (`milli service restart`, or Ctrl+C and `milli`) to use the new settings.")
		return
	}
	fmt.Fprint(w, "Restarting Milli… ")
	deadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) {
		time.Sleep(200 * time.Millisecond)
		if now, ok := instance.Running(dir); ok && now.Port != 0 && now.Started != info.Started {
			fmt.Fprintln(w, "done.")
			return
		}
	}
	fmt.Fprintln(w, "it hasn't come back yet: see `milli service status`, or the terminal it runs in.")
}

// idleEvery is how often the server looks whether its programs have ended, to restart.
const idleEvery = 2 * time.Second

// restartWhenUpdated cancels ctx (with errUpdated) once replaced is closed (the program
// file at exe was replaced: update.Watch) and idle reports nothing would be lost (nil: at
// once). It logs why it waits.
func restartWhenUpdated(ctx context.Context, cancel context.CancelCauseFunc, replaced <-chan struct{}, exe string, idle func() bool, log *slog.Logger) {
	restartWhenReady(ctx, cancel, replaced, exe, idle, nil, log)
}

// restartWhenReady is restartWhenUpdated that also waits for ready (nil: at once): the new
// version would refuse to start before `milli setup`, so until it has run, this one keeps
// running.
func restartWhenReady(ctx context.Context, cancel context.CancelCauseFunc, replaced <-chan struct{}, exe string, idle, ready func() bool, log *slog.Logger) {
	select {
	case <-ctx.Done():
		return
	case <-replaced:
	}
	if ready != nil && !ready() {
		log.Warn("milli was updated, but the new version needs `milli setup` first: run it, and Milli restarts as the new version", "exe", exe)
		tick := time.NewTicker(idleEvery)
		defer tick.Stop()
		for !ready() {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
			}
		}
	}
	if idle != nil && !idle() {
		log.Info("milli was updated: restarting as the new version once no program is running (in a run or a terminal)", "exe", exe)
		tick := time.NewTicker(idleEvery)
		defer tick.Stop()
		for !idle() {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
			}
		}
	}
	log.Info("milli was updated: restarting as the new version", "exe", exe)
	cancel(errUpdated)
}

// restartIfAsked turns err into a restartError when ctx was cancelled to restart (an
// update, new settings).
func restartIfAsked(ctx context.Context, exe string, err error) error {
	if cause := context.Cause(ctx); errors.Is(cause, errUpdated) || errors.Is(cause, errReconfigured) {
		return &restartError{exe: exe}
	}
	return err
}
