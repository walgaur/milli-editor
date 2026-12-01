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
	id := req.ID
	if id == "" {
		id = NewRunID()
	}
	req.runID = id
	ctx, cancel := context.WithCancel(ctx) // StopRun cancels it
	defer cancel()
	r.reg.add(RunInfo{
		ID:          id,
		File:        req.FileName,
		Path:        req.Path,
		Folder:      req.Folder,
		Client:      req.Client,
		Started:     time.Now(),
		Interactive: req.Interactive,
		Cases:       len(req.Cases),
	}, cancel)
	defer r.reg.remove(id)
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

// NewRunID returns a random run id.
func NewRunID() string {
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

// pendingChunk is output (or another event) waiting for the next flush.
type pendingChunk struct {
	event  string // "" = output; otherwise RunEventPhase, RunEventCaseStart or RunEventCaseResult
	phase  string
	stream Stream
	data   []byte
	kase   int // test case index, -1 = none
	result *api.RunResult
}

// streamSink turns output into run events. Chunks are batched per flush interval (adjacent
// chunks of the same stream are merged), and a multi-byte UTF-8 character split across
// writes is held back until complete, so events always carry valid text.
type streamSink struct {
	emit func([]api.RunEvent)

	mu      sync.Mutex
	pending []pendingChunk
	partial [len(streamNames)][]byte
	kase    int // current test case, -1 = none
	closed  bool
	wake    chan struct{}
	stopped chan struct{}
}

func newStreamSink(emit func([]api.RunEvent)) *streamSink {
	s := &streamSink{emit: emit, kase: -1, wake: make(chan struct{}, 1), stopped: make(chan struct{})}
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
	s.appendLocked(pendingChunk{stream: stream, data: complete, kase: s.kase})
	s.mu.Unlock()
	s.signal()
}

// Phase implements PhaseListener.
func (s *streamSink) Phase(phase string) {
	s.mu.Lock()
	s.pending = append(s.pending, pendingChunk{event: api.RunEventPhase, phase: phase, kase: -1})
	s.mu.Unlock()
	s.signal()
}

// CaseStart implements CaseListener: output from now on belongs to case i.
func (s *streamSink) CaseStart(i int) {
	s.mu.Lock()
	s.kase = i
	s.pending = append(s.pending, pendingChunk{event: api.RunEventCaseStart, kase: i})
	s.mu.Unlock()
	s.signal()
}

// CaseResult implements CaseListener: case i is done (its held-back bytes go out first).
func (s *streamSink) CaseResult(i int, res api.RunResult) {
	s.mu.Lock()
	s.flushPartialLocked()
	s.pending = append(s.pending, pendingChunk{event: api.RunEventCaseResult, kase: i, result: &res})
	s.kase = -1
	s.mu.Unlock()
	s.signal()
}

func (s *streamSink) appendLocked(c pendingChunk) {
	if len(c.data) == 0 {
		return
	}
	if n := len(s.pending); n > 0 {
		last := &s.pending[n-1]
		if last.event == "" && last.stream == c.stream && last.kase == c.kase {
			last.data = append(last.data, c.data...)
			return
		}
	}
	s.pending = append(s.pending, pendingChunk{stream: c.stream, data: append([]byte(nil), c.data...), kase: c.kase})
}

// flushPartialLocked queues held-back partial characters (invalid bytes become U+FFFD).
func (s *streamSink) flushPartialLocked() {
	for stream, rest := range s.partial {
		s.appendLocked(pendingChunk{stream: Stream(stream), data: rest, kase: s.kase})
		s.partial[stream] = nil
	}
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
			var e api.RunEvent
			switch c.event {
			case "":
				e = api.RunEvent{Type: api.RunEventOutput, Stream: streamNames[c.stream], Data: string(c.data)}
			case api.RunEventPhase:
				e = api.RunEvent{Type: api.RunEventPhase, Phase: c.phase}
			default:
				e = api.RunEvent{Type: c.event, Result: c.result}
			}
			if c.kase >= 0 {
				e.Case = ptr(c.kase)
			}
			events = append(events, e)
		}
		s.emit(events)
	}
	return !closed
}

// close emits everything still pending (including held-back partial characters) and stops.
func (s *streamSink) close() {
	s.mu.Lock()
	s.flushPartialLocked()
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
