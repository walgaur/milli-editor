package runner

import (
	"sync"
	"time"
	"unicode/utf8"

	"milli/internal/api"
)

// streamFlushInterval batches output into at most ~60 events per second.
const streamFlushInterval = 16 * time.Millisecond

var streamNames = [...]api.OutputStream{StreamCompile: api.StreamCompile, StreamStdout: api.StreamStdout, StreamStderr: api.StreamStderr}

// pendingChunk is output (or another event) waiting for the next flush.
type pendingChunk struct {
	event  api.RunEventType // "" = output; otherwise RunEventPhase, RunEventCaseStart or RunEventCaseResult
	phase  api.RunPhase
	stream Stream
	data   []byte
	kase   int // test case index, -1 = none
	result *api.RunResult
}

// eventObserver turns what a run does into run events. Output is batched per flush
// interval (adjacent chunks of the same stream are merged), and a multi-byte UTF-8
// character split across chunks is held back until complete, so events carry valid text.
type eventObserver struct {
	emit func([]api.RunEvent)

	mu      sync.Mutex
	pending []pendingChunk
	partial [len(streamNames)][]byte
	kase    int // current test case, -1 = none
	closed  bool
	wake    chan struct{}
	stopped chan struct{}
}

func newEventObserver(emit func([]api.RunEvent)) *eventObserver {
	s := &eventObserver{emit: emit, kase: -1, wake: make(chan struct{}, 1), stopped: make(chan struct{})}
	go s.loop()
	return s
}

// Output never blocks on the page: what waits is bounded by the run's output limit (and
// the compile output cap).
func (s *eventObserver) Output(stream Stream, p []byte) {
	s.mu.Lock()
	data := p
	if len(s.partial[stream]) > 0 { // a character started in the previous chunk
		data = append(s.partial[stream], p...)
	}
	complete, rest := splitIncompleteUTF8(data)
	s.partial[stream] = append(s.partial[stream][:0:0], rest...)
	s.appendLocked(pendingChunk{stream: stream, data: complete, kase: s.kase})
	s.mu.Unlock()
	s.signal()
}

func (s *eventObserver) Phase(phase api.RunPhase) {
	s.mu.Lock()
	s.pending = append(s.pending, pendingChunk{event: api.RunEventPhase, phase: phase, kase: -1})
	s.mu.Unlock()
	s.signal()
}

// CaseStart: output from now on belongs to case i.
func (s *eventObserver) CaseStart(i int) {
	s.mu.Lock()
	s.kase = i
	s.pending = append(s.pending, pendingChunk{event: api.RunEventCaseStart, kase: i})
	s.mu.Unlock()
	s.signal()
}

// CaseResult: case i is done (its held-back bytes go out first).
func (s *eventObserver) CaseResult(i int, res api.RunResult) {
	s.mu.Lock()
	s.flushPartialLocked()
	s.pending = append(s.pending, pendingChunk{event: api.RunEventCaseResult, kase: i, result: &res})
	s.kase = -1
	s.mu.Unlock()
	s.signal()
}

func (s *eventObserver) appendLocked(c pendingChunk) {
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
func (s *eventObserver) flushPartialLocked() {
	for stream, rest := range s.partial {
		s.appendLocked(pendingChunk{stream: Stream(stream), data: rest, kase: s.kase})
		s.partial[stream] = nil
	}
}

func (s *eventObserver) signal() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

func (s *eventObserver) loop() {
	defer close(s.stopped)
	for range s.wake {
		time.Sleep(streamFlushInterval) // let more output accumulate into this batch
		if !s.flush() {
			return
		}
	}
}

// flush emits pending events; it returns false once the sink is closed and drained.
func (s *eventObserver) flush() bool {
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
func (s *eventObserver) close() {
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
