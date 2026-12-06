package process

import (
	"fmt"
	"io"
	"os"
	"sync"
)

// pipes are created explicitly (instead of letting os/exec copy) so that Wait returns
// as soon as the main process exits, even if a child still holds the pipes open.
type pipes struct {
	stdinR, stdinW   *os.File
	stdoutR, stdoutW *os.File
	stderrR, stderrW *os.File
}

func newPipes() (*pipes, error) {
	var p pipes
	var err error
	if p.stdinR, p.stdinW, err = os.Pipe(); err != nil {
		return nil, fmt.Errorf("create stdin pipe: %w", err)
	}
	if p.stdoutR, p.stdoutW, err = os.Pipe(); err != nil {
		p.closeAll()
		return nil, fmt.Errorf("create stdout pipe: %w", err)
	}
	if p.stderrR, p.stderrW, err = os.Pipe(); err != nil {
		p.closeAll()
		return nil, fmt.Errorf("create stderr pipe: %w", err)
	}
	return &p, nil
}

// pump feeds stdin and copies stdout/stderr; the returned channel closes when both
// output streams reached EOF (or were closed).
func (p *pipes) pump(spec Spec) <-chan struct{} {
	go func() {
		if spec.Stdin != nil {
			_, _ = io.Copy(p.stdinW, spec.Stdin) // EPIPE if the program exits without reading
		}
		_ = p.stdinW.Close()
	}()
	var wg sync.WaitGroup
	copyStream := func(dst io.Writer, src *os.File) {
		defer wg.Done()
		if dst == nil {
			dst = io.Discard
		}
		_, _ = io.Copy(dst, src)
	}
	wg.Add(2)
	go copyStream(spec.Stdout, p.stdoutR)
	go copyStream(spec.Stderr, p.stderrR)
	done := make(chan struct{})
	go func() {
		wg.Wait()
		close(done)
	}()
	return done
}

func (p *pipes) closeChildEnds() {
	closeFiles(p.stdinR, p.stdoutW, p.stderrW)
}

func (p *pipes) closeParentEnds() {
	closeFiles(p.stdinW, p.stdoutR, p.stderrR)
}

func (p *pipes) closeAll() {
	p.closeChildEnds()
	p.closeParentEnds()
}

func closeFiles(files ...*os.File) {
	for _, f := range files {
		if f != nil {
			_ = f.Close()
		}
	}
}
