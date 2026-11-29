package runner

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"sync"
	"time"
	"unicode/utf8"

	"milli/internal/api"
)

const (
	// streamFlushInterval batches output into at most ~60 events per second.
	streamFlushInterval = 16 * time.Millisecond
	// maxPendingStdin bounds input queued for a program that isn't reading it.
	maxPendingStdin = 1 << 20
)

// Errors returned by WriteStdin.
var (
	ErrRunNotFound = errors.New("run not found or already finished")
	ErrStdinClosed = errors.New("stdin already closed")
	ErrStdinFull   = errors.New("too much input is waiting to be read")
)

// RunStream runs a request and reports progress through emit, in order: a "started" event
// carrying the run id (for WriteStdin), phase changes, output chunks as the program produces
// them, and finally the "result" event (whose output fields are empty: it was all streamed).
// emit is never called concurrently. Cancelling ctx stops the run, as with Run.
func (r *Runner) RunStream(ctx context.Context, req Request, emit func(api.RunEvent)) {
	id := newRunID()
	if req.Interactive {
		input := newInputQueue()
		req.StdinStream = input
		r.live.add(id, input)
		defer r.live.remove(id)
		defer input.finish() // unblocks the stdin copier once the program is gone
	}
	emit(api.RunEvent{Type: api.RunEventStarted, ID: id})

	sink := newStreamSink(func(events []api.RunEvent) {
		for _, e := range events {
			emit(e)
		}
	})
	res := r.Run(ctx, req, sink)
	sink.close()
	emit(api.RunEvent{Type: api.RunEventResult, Result: &res})
}

// WriteStdin queues input for an interactive run; eof closes its stdin afterwards.
func (r *Runner) WriteStdin(id, data string, eof bool) error {
	input, ok := r.live.get(id)
	if !ok {
		return ErrRunNotFound
	}
	return input.write(data, eof)
}

func newRunID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// ---------------------------------------------------------------- live runs

type liveRuns struct {
	mu   sync.Mutex
	runs map[string]*inputQueue
}

func (l *liveRuns) add(id string, q *inputQueue) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.runs == nil {
		l.runs = map[string]*inputQueue{}
	}
	l.runs[id] = q
}

func (l *liveRuns) get(id string) (*inputQueue, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	q, ok := l.runs[id]
	return q, ok
}

func (l *liveRuns) remove(id string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.runs, id)
}

// ---------------------------------------------------------------- input queue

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

// ---------------------------------------------------------------- stream sink

var streamNames = [...]string{StreamCompile: api.StreamCompile, StreamStdout: api.StreamStdout, StreamStderr: api.StreamStderr}

// pendingChunk is output (or a phase change) waiting for the next flush.
type pendingChunk struct {
	phase  string // set for phase events
	stream Stream
	data   []byte
}

// streamSink turns output into run events. Chunks are batched per flush interval (adjacent
// chunks of the same stream are merged), and a multi-byte UTF-8 character split across
// writes is held back until complete, so events always carry valid text.
type streamSink struct {
	emit func([]api.RunEvent)

	mu      sync.Mutex
	pending []pendingChunk
	partial [len(streamNames)][]byte
	closed  bool
	wake    chan struct{}
	stopped chan struct{}
}

func newStreamSink(emit func([]api.RunEvent)) *streamSink {
	s := &streamSink{emit: emit, wake: make(chan struct{}, 1), stopped: make(chan struct{})}
	go s.loop()
	return s
}

// Write implements OutputSink. It never blocks on the client: pending output is bounded by
// the run's output limit (and the compile output cap).
func (s *streamSink) Write(stream Stream, p []byte) {
	s.mu.Lock()
	data := append(s.partial[stream], p...)
	complete, rest := splitIncompleteUTF8(data)
	s.partial[stream] = append([]byte(nil), rest...)
	s.appendLocked(pendingChunk{stream: stream, data: complete})
	s.mu.Unlock()
	s.signal()
}

// Phase implements PhaseListener.
func (s *streamSink) Phase(phase string) {
	s.mu.Lock()
	s.pending = append(s.pending, pendingChunk{phase: phase})
	s.mu.Unlock()
	s.signal()
}

func (s *streamSink) appendLocked(c pendingChunk) {
	if len(c.data) == 0 {
		return
	}
	if n := len(s.pending); n > 0 && s.pending[n-1].phase == "" && s.pending[n-1].stream == c.stream {
		s.pending[n-1].data = append(s.pending[n-1].data, c.data...)
		return
	}
	s.pending = append(s.pending, pendingChunk{stream: c.stream, data: append([]byte(nil), c.data...)})
}

func (s *streamSink) signal() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

func (s *streamSink) loop() {
	defer close(s.stopped)
	for range s.wake {
		time.Sleep(streamFlushInterval) // let more output accumulate into this batch
		if !s.flush() {
			return
		}
	}
}

// flush emits pending events; it returns false once the sink is closed and drained.
func (s *streamSink) flush() bool {
	s.mu.Lock()
	batch := s.pending
	s.pending = nil
	closed := s.closed
	s.mu.Unlock()
	if len(batch) > 0 {
		events := make([]api.RunEvent, 0, len(batch))
		for _, c := range batch {
			if c.phase != "" {
				events = append(events, api.RunEvent{Type: api.RunEventPhase, Phase: c.phase})
			} else {
				events = append(events, api.RunEvent{Type: api.RunEventOutput, Stream: streamNames[c.stream], Data: string(c.data)})
			}
		}
		s.emit(events)
	}
	return !closed
}

// close emits everything still pending (including held-back partial characters) and stops.
func (s *streamSink) close() {
	s.mu.Lock()
	for stream, rest := range s.partial {
		s.appendLocked(pendingChunk{stream: Stream(stream), data: rest}) // invalid bytes become U+FFFD
		s.partial[stream] = nil
	}
	s.closed = true
	s.mu.Unlock()
	s.signal()
	<-s.stopped
	s.flush() // anything written between the last flush and close
}

// splitIncompleteUTF8 splits off a trailing, incomplete multi-byte UTF-8 sequence.
func splitIncompleteUTF8(b []byte) (complete, rest []byte) {
	for i := len(b) - 1; i >= 0 && i >= len(b)-utf8.UTFMax; i-- {
		if utf8.RuneStart(b[i]) {
			if !utf8.FullRune(b[i:]) {
				return b[:i], b[i:]
			}
			break
		}
	}
	return b, nil
}
