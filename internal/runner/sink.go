package runner

import (
	"bytes"
	"io"
	"sync"
)

// Stream identifies where a chunk of output came from.
type Stream int

// Output streams.
const (
	StreamCompile Stream = iota // compiler stdout+stderr
	StreamStdout
	StreamStderr
)

// OutputSink receives output as it is produced. v1 buffers everything and returns it when
// the run ends; live streaming (SSE/WebSocket) only needs another sink implementation.
// Implementations must be safe for concurrent use and must not block for long.
type OutputSink interface {
	Write(stream Stream, p []byte)
}

// BufferSink collects output in memory.
type BufferSink struct {
	mu      sync.Mutex
	streams [3]bytes.Buffer
}

// NewBufferSink returns an empty BufferSink.
func NewBufferSink() *BufferSink { return &BufferSink{} }

// Write implements OutputSink.
func (b *BufferSink) Write(stream Stream, p []byte) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.streams[stream].Write(p)
}

// String returns everything written to a stream so far.
func (b *BufferSink) String(stream Stream) string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.streams[stream].String()
}

// capWriter adapts a sink stream to io.Writer while enforcing a byte budget shared with
// other capWriters. Once the budget is spent, further output is discarded (never blocks
// the program's pipe) and onExceed is called once.
type capWriter struct {
	budget *budget
	sink   OutputSink
	stream Stream
}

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

func (b *budget) writer(sink OutputSink, stream Stream) io.Writer {
	return &capWriter{budget: b, sink: sink, stream: stream}
}

// Exceeded reports whether output was dropped.
func (b *budget) Exceeded() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.exceeded
}

func (w *capWriter) Write(p []byte) (int, error) {
	b := w.budget
	b.mu.Lock()
	if b.exceeded {
		b.mu.Unlock()
		return len(p), nil
	}
	n := int64(len(p))
	if n > b.remaining {
		n = b.remaining
	}
	b.remaining -= n
	exceeded := n < int64(len(p))
	b.exceeded = exceeded
	// Write while holding the lock so streams sharing a budget keep a consistent total.
	if n > 0 {
		w.sink.Write(w.stream, p[:n])
	}
	b.mu.Unlock()
	if exceeded {
		b.onExceed()
	}
	return len(p), nil
}
