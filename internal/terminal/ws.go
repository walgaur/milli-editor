package terminal

import (
	"bytes"
	"context"
	"encoding/json"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"

	"milli/internal/api"
)

// The WebSocket protocol. Binary messages are terminal data: output to the page,
// keystrokes from it. Text messages are JSON (api.TerminalRequest, api.TerminalMessage):
//
//	page → milli: {"type":"resize","cols":120,"rows":30}  {"type":"ack","bytes":65536}
//	milli → page: {"type":"info","title":"vim","cwd":"/home/a"}  {"type":"exit","code":0}
//
// The first message is an info, then the recent output. Its "again" says that a page was sent
// that output before: this one doesn't answer the questions programs asked in it once more.
//
// The page acks output once it has shown it; milli stops reading the terminal while more
// than highWater bytes are unacked, so a flood (`yes`) can't swamp the page. A page that acks
// nothing for silentFor (its computer sleeps) is disconnected, so the program goes on, as it
// does without a page; it connects again by itself and gets the recent output.

// attachment is the page connected to a terminal (one at a time).
type attachment struct {
	client  string
	out     chan []byte
	ctrl    chan []byte
	pending atomic.Int64
	acked   chan struct{} // signalled when acks arrive
	gone    chan struct{}
	silent  atomic.Bool // gone because it acked nothing
	once    sync.Once
}

// silentFor is how long the program in a terminal waits for a page that shows nothing of its
// output (a variable for tests).
var silentFor = 10 * time.Second

func newAttachment(client string) *attachment {
	return &attachment{
		client: client,
		out:    make(chan []byte, 64),
		ctrl:   make(chan []byte, 16),
		acked:  make(chan struct{}, 1),
		gone:   make(chan struct{}),
	}
}

func (a *attachment) detach() { a.once.Do(func() { close(a.gone) }) }

// send queues output, first waiting while the page is too far behind.
func (a *attachment) send(data []byte) {
	for a.pending.Load() > highWater {
		select {
		case <-a.acked:
		case <-a.gone:
			return
		case <-time.After(silentFor):
			a.silent.Store(true)
			a.detach()
			return
		}
	}
	a.pending.Add(int64(len(data)))
	select {
	case a.out <- data:
	case <-a.gone:
	}
}

// control queues a control message; dropped if the page isn't reading them.
func (a *attachment) control(msg api.TerminalMessage) {
	b, err := json.Marshal(msg)
	if err != nil {
		return
	}
	select {
	case a.ctrl <- b:
	default:
	}
}

func (a *attachment) ack(n int64) {
	a.pending.Add(-n)
	select {
	case a.acked <- struct{}{}:
	default:
	}
}

// attach connects a page, replacing any other, and returns the output to replay; again is
// true when a page was attached before.
func (s *Session) attach(client string) (a *attachment, replay []byte, again bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.att != nil {
		s.att.detach()
	}
	a = newAttachment(client)
	s.att = a
	again, s.attached = s.attached, true
	// After the output, the modes as they are now: the switches may be older than it. An
	// escape sequence it ends in the middle of comes last, next to its rest.
	cut := s.modes.pending
	replay = append(bytes.TrimSuffix(s.replay(), cut), s.modes.now()...)
	return a, append(replay, cut...), again
}

func (s *Session) release(a *attachment) {
	a.detach()
	s.mu.Lock()
	if s.att == a {
		s.att = nil
	}
	s.mu.Unlock()
}

func (s *Session) detachClient(client string) {
	s.mu.Lock()
	a := s.att
	s.mu.Unlock()
	if a != nil && a.client == client {
		a.detach()
	}
}

// maxFrame is the most output sent in one message (several reads are joined up to it).
const maxFrame = 256 << 10

// maxMessage is the largest message a page may send (it sends a paste in smaller pieces).
const maxMessage = 1 << 20

// Serve connects a page to the terminal until either goes away, and says why it ended (for
// the log).
func (s *Session) Serve(ctx context.Context, conn *websocket.Conn, client string) (why string) {
	conn.SetReadLimit(maxMessage)
	a, history, again := s.attach(client)
	defer s.release(a)
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	// Writer: the recent output, then live output and control messages.
	writeDone := make(chan struct{})
	why = "the connection closed" // the writer may know better
	go func() {
		defer close(writeDone)
		defer cancel()
		write := func(typ websocket.MessageType, b []byte) bool {
			return conn.Write(ctx, typ, b) == nil
		}
		writeJSON := func(msg api.TerminalMessage) bool {
			b, err := json.Marshal(msg)
			return err == nil && write(websocket.MessageText, b)
		}
		title, cwd := s.Info()
		if !writeJSON(api.TerminalMessage{Type: api.TerminalSaysInfo, Title: title, Cwd: cwd, Again: again}) {
			return
		}
		if len(history) > 0 {
			a.pending.Add(int64(len(history)))
			if !write(websocket.MessageBinary, history) {
				return
			}
		}
		for {
			select {
			case data := <-a.out:
				// Join what's waiting into one message.
			join:
				for len(data) < maxFrame {
					select {
					case more := <-a.out:
						data = append(data, more...)
					default:
						break join
					}
				}
				if !write(websocket.MessageBinary, data) {
					return
				}
			case msg := <-a.ctrl:
				if !write(websocket.MessageText, msg) {
					return
				}
			case <-a.gone:
				if a.silent.Load() {
					why = "the page showed none of its output"
					conn.Close(websocket.StatusTryAgainLater, "the page is too far behind")
					return
				}
				why = "another tab took it over"
				conn.Close(api.TerminalTaken, "the terminal is open in another tab")
				return
			case <-s.done:
				// Everything read was queued before done: send it, then say how it ended.
				for {
					select {
					case data := <-a.out:
						if !write(websocket.MessageBinary, data) {
							return
						}
						continue
					default:
					}
					break
				}
				if s.stopping.Load() {
					// Milli is stopping, maybe to restart as a new version: no "exit", so the
					// page keeps the pane and gets a new shell in its folder once Milli is back.
					why = "milli is stopping"
					conn.Close(websocket.StatusGoingAway, why)
					return
				}
				why = "its shell ended"
				writeJSON(api.TerminalMessage{Type: api.TerminalSaysExit, Code: s.exitStatus()})
				conn.Close(websocket.StatusNormalClosure, "exited")
				return
			case <-ctx.Done():
				return
			}
		}
	}()

	// Reader: keystrokes, size, acks. Nothing here waits for the program.
	redrawn := false
	for {
		typ, data, err := conn.Read(ctx)
		if err != nil {
			break
		}
		if typ == websocket.MessageBinary {
			s.input(data)
			continue
		}
		var msg api.TerminalRequest
		if json.Unmarshal(data, &msg) != nil {
			continue
		}
		switch msg.Type {
		case api.TerminalResize:
			_ = s.resize(msg.Cols, msg.Rows)
			// The page's first size after it attached: a full-screen program draws itself
			// again, cleanly (what the replay shows of it may be in pieces).
			if !redrawn {
				redrawn = true
				if s.fullScreen() {
					go s.redraw()
				}
			}
		case api.TerminalAck:
			a.ack(msg.Bytes)
		}
	}
	cancel()
	<-writeDone
	conn.CloseNow()
	return why
}
