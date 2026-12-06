package runner

import (
	"io"
	"strings"
	"sync"
)

// budget is an output limit shared by several streams (a program's stdout and stderr).
// Once it's spent, more output is dropped (never blocking the program's pipe) and
// onExceed is called once.
type budget struct {
	mu        sync.Mutex
	remaining int64
	exceeded  bool
	onExceed  func()
}

func newBudget(limit int64, onExceed func()) *budget {
	if onExceed == nil {
		onExceed = func() {}
	}
	return &budget{remaining: limit, onExceed: onExceed}
}

// writer is an io.Writer for one stream that passes output on to obs within the budget.
func (b *budget) writer(obs Observer, stream Stream) io.Writer {
	return &budgetWriter{budget: b, obs: obs, stream: stream}
}

// Exceeded reports whether output was dropped.
func (b *budget) Exceeded() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.exceeded
}

type budgetWriter struct {
	budget *budget
	obs    Observer
	stream Stream
}

func (w *budgetWriter) Write(p []byte) (int, error) {
	b := w.budget
	b.mu.Lock()
	if b.exceeded {
		b.mu.Unlock()
		return len(p), nil
	}
	n := min(int64(len(p)), b.remaining)
	b.remaining -= n
	exceeded := n < int64(len(p))
	b.exceeded = exceeded
	// Passed on while holding the lock, so streams sharing the budget stay in order.
	if n > 0 {
		w.obs.Output(w.stream, p[:n])
	}
	b.mu.Unlock()
	if exceeded {
		b.onExceed()
	}
	return len(p), nil
}

// tailWriter passes writes on and keeps the last few hundred bytes, to recognise a
// language's "compilation failed" line at the end of stderr.
type tailWriter struct {
	next io.Writer
	buf  []byte
}

const tailKeep = 512

func (w *tailWriter) Write(p []byte) (int, error) {
	w.buf = append(w.buf, p...)
	if len(w.buf) > tailKeep {
		w.buf = w.buf[len(w.buf)-tailKeep:]
	}
	return w.next.Write(p)
}

func (w *tailWriter) endsWith(line string) bool {
	return strings.HasSuffix(strings.TrimRight(string(w.buf), " \t\r\n"), line)
}
