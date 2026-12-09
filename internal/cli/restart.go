package cli

import (
	"context"
	"errors"
	"log/slog"
	"time"
)

// restartError ends serve or tray when its program file was replaced (an upgrade, a new
// build): Execute then runs the new version in this process's place, with the same
// arguments.
type restartError struct{ exe string }

func (e *restartError) Error() string {
	return "the milli program was replaced: restarting as the new version"
}

// errUpdated cancels a command's context when it should restart as the new version.
var errUpdated = errors.New("updated")

// idleEvery is how often the server looks whether its programs have ended, to restart.
const idleEvery = 2 * time.Second

// restartWhenUpdated cancels ctx (with errUpdated) once replaced is closed (the program
// file at exe was replaced: update.Watch) and idle reports nothing would be lost (nil: at
// once). It logs why it waits.
func restartWhenUpdated(ctx context.Context, cancel context.CancelCauseFunc, replaced <-chan struct{}, exe string, idle func() bool, log *slog.Logger) {
	select {
	case <-ctx.Done():
		return
	case <-replaced:
	}
	if idle != nil && !idle() {
		log.Info("milli was updated: restarting as the new version once no program is running", "exe", exe)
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

// restartIfUpdated turns err into a restartError when ctx was cancelled because of an update.
func restartIfUpdated(ctx context.Context, exe string, err error) error {
	if errors.Is(context.Cause(ctx), errUpdated) {
		return &restartError{exe: exe}
	}
	return err
}
