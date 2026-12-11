package cli

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"

	"golang.org/x/sys/unix"
)

// prompter asks questions in the terminal: plain answers, and secret ones (a password)
// that aren't shown while typed. Tests give it text instead of a terminal.
type prompter struct {
	ctx context.Context
	in  *bufio.Reader
	out io.Writer
	// hide turns echo off until the returned function turns it back on (nil: no
	// terminal, nothing to hide).
	hide func() (restore func(), err error)
}

// errNoTerminal: the command asks questions and needs someone at a terminal.
var errNoTerminal = errors.New("this asks for a password: run it in a terminal")

// errCancelled: the questions were left with Ctrl+C or an end of input.
var errCancelled = errors.New("cancelled: nothing was changed")

// terminalPrompter asks on this process's terminal; errNoTerminal when stdin isn't one.
func terminalPrompter(ctx context.Context, out io.Writer) (*prompter, error) {
	fd := int(os.Stdin.Fd())
	if !isTerminal(fd) {
		return nil, errNoTerminal
	}
	return &prompter{ctx: ctx, in: bufio.NewReader(os.Stdin), out: out, hide: func() (func(), error) {
		return echoOff(fd)
	}}, nil
}

func isTerminal(fd int) bool {
	_, err := unix.IoctlGetTermios(fd, unix.TCGETS)
	return err == nil
}

// echoOff stops the terminal showing what's typed (the line is still read as a whole).
func echoOff(fd int) (restore func(), err error) {
	old, err := unix.IoctlGetTermios(fd, unix.TCGETS)
	if err != nil {
		return nil, err
	}
	quiet := *old
	quiet.Lflag &^= unix.ECHO
	if err := unix.IoctlSetTermios(fd, unix.TCSETS, &quiet); err != nil {
		return nil, err
	}
	return func() { _ = unix.IoctlSetTermios(fd, unix.TCSETS, old) }, nil
}

// readLine reads one line; Ctrl+C (the context) or the end of input cancels.
func (p *prompter) readLine() (string, error) {
	type result struct {
		line string
		err  error
	}
	ch := make(chan result, 1)
	go func() {
		line, err := p.in.ReadString('\n')
		ch <- result{line, err}
	}()
	select {
	case <-p.ctx.Done():
		return "", errCancelled
	case r := <-ch:
		if r.err != nil && (r.line == "" || !errors.Is(r.err, io.EOF)) {
			return "", errCancelled
		}
		return strings.TrimRight(r.line, "\r\n"), nil
	}
}

// ask shows a question and returns the answer, trimmed.
func (p *prompter) ask(question string) (string, error) {
	fmt.Fprint(p.out, question)
	line, err := p.readLine()
	return strings.TrimSpace(line), err
}

// secret asks for something not to be shown while typed (kept as typed, spaces included).
func (p *prompter) secret(question string) (string, error) {
	fmt.Fprint(p.out, question)
	if p.hide != nil {
		restore, err := p.hide()
		if err != nil {
			return "", err
		}
		defer func() {
			restore()
			fmt.Fprintln(p.out) // the Enter typed wasn't shown
		}()
	}
	return p.readLine()
}

// yes asks a yes/no question; Enter alone gives def.
func (p *prompter) yes(question string, def bool) (bool, error) {
	hint := " [y/N] "
	if def {
		hint = " [Y/n] "
	}
	for {
		answer, err := p.ask(question + hint)
		if err != nil {
			return false, err
		}
		switch strings.ToLower(answer) {
		case "":
			return def, nil
		case "y", "yes":
			return true, nil
		case "n", "no":
			return false, nil
		}
		fmt.Fprintln(p.out, "Type y or n.")
	}
}
