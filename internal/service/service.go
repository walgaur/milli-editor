// Package service runs milli as a per-user background service: a systemd user service
// on Linux, a launchd agent on macOS and a Windows service, via kardianos/service.
package service

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/signal"
	"syscall"

	kservice "github.com/kardianos/service"
)

// Actions accepted by Control.
var Actions = []string{"install", "uninstall", "start", "stop", "restart"}

// ServeFunc runs the server until ctx is cancelled.
type ServeFunc func(ctx context.Context) error

func config() *kservice.Config {
	return &kservice.Config{
		Name:        "milli",
		DisplayName: "milli",
		Description: "milli local code runner (serves the editor on localhost).",
		Arguments:   []string{"serve"},
		// TODO(spec): kardianos ignores UserService on Windows, where services run as
		// LocalSystem; a per-user logon task would match the other platforms better.
		Option: kservice.KeyValue{"UserService": true},
	}
}

// program adapts a ServeFunc to kardianos' Start/Stop interface.
type program struct {
	serve  ServeFunc
	cancel context.CancelFunc
	done   chan error
}

func (p *program) Start(kservice.Service) error {
	ctx, cancel := context.WithCancel(context.Background())
	p.cancel = cancel
	p.done = make(chan error, 1)
	go func() {
		err := p.serve(ctx)
		p.done <- err
		if err != nil {
			fmt.Fprintln(os.Stderr, "milli:", err)
			os.Exit(1)
		}
	}()
	return nil
}

func (p *program) Stop(kservice.Service) error {
	p.cancel()
	return <-p.done
}

func newService(serve ServeFunc) (kservice.Service, error) {
	s, err := kservice.New(&program{serve: serve}, config())
	if err != nil {
		return nil, fmt.Errorf("service setup: %w", err)
	}
	return s, nil
}

// Run runs serve in the foreground (stopping on Ctrl+C/SIGTERM), or under the OS service
// manager when launched by it.
func Run(serve ServeFunc) error {
	if kservice.Interactive() {
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer stop()
		return serve(ctx)
	}
	s, err := newService(serve)
	if err != nil {
		return err
	}
	return s.Run()
}

// Control performs a service action (install, uninstall, start, stop, restart).
func Control(action string) error {
	s, err := newService(nil)
	if err != nil {
		return err
	}
	if err := kservice.Control(s, action); err != nil {
		return fmt.Errorf("service %s: %w", action, err)
	}
	return nil
}

// Status describes whether the service is installed and running.
func Status() (string, error) {
	s, err := newService(nil)
	if err != nil {
		return "", err
	}
	st, err := s.Status()
	if errors.Is(err, kservice.ErrNotInstalled) {
		return "not installed", nil
	}
	if err != nil {
		return "", fmt.Errorf("service status: %w", err)
	}
	switch st {
	case kservice.StatusRunning:
		return "running", nil
	case kservice.StatusStopped:
		return "stopped", nil
	default:
		return "unknown", nil
	}
}
