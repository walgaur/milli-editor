package runner

import (
	"errors"
	"io"
	"sync"
)

// maxPendingStdin bounds input queued for a program that isn't reading it.
const maxPendingStdin = 1 << 20

// Errors returned by WriteStdin.
var (
	ErrRunNotFound = errors.New("run not found or already finished")
	ErrStdinClosed = errors.New("stdin already closed")
	ErrStdinFull   = errors.New("too much input is waiting to be read")
)

// inputQueue is an io.Reader fed by HTTP requests. Writes never block (the program may not
// be reading yet); Read blocks until input arrives, EOF is sent, or the run finishes.
type inputQueue struct {
	mu   sync.Mutex
	cond *sync.Cond
	buf  []byte
	eof  bool // the user closed stdin
	done bool // the run finished
}

func newInputQueue() *inputQueue {
	q := &inputQueue{}
	q.cond = sync.NewCond(&q.mu)
	return q
}

func (q *inputQueue) Read(p []byte) (int, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	for len(q.buf) == 0 && !q.eof && !q.done {
		q.cond.Wait()
	}
	if len(q.buf) > 0 && !q.done {
		n := copy(p, q.buf)
		q.buf = q.buf[n:]
		return n, nil
	}
	return 0, io.EOF
}

func (q *inputQueue) write(data string, eof bool) error {
	q.mu.Lock()
	defer q.mu.Unlock()
	switch {
	case q.done:
		return ErrRunNotFound
	case q.eof:
		return ErrStdinClosed
	case len(q.buf)+len(data) > maxPendingStdin:
		return ErrStdinFull
	}
	q.buf = append(q.buf, data...)
	q.eof = eof
	q.cond.Broadcast()
	return nil
}

func (q *inputQueue) finish() {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.done = true
	q.cond.Broadcast()
}
