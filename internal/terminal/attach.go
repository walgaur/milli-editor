package terminal

import (
	"context"
	"encoding/json"
	"sync"
	"sync/atomic"

	"github.com/coder/websocket"
)

// The WebSocket protocol. Binary messages are terminal data: output to the page,
// keystrokes from it. Text messages are JSON:
//
//	page → milli: {"type":"resize","cols":120,"rows":30}  {"type":"ack","bytes":65536}
//	milli → page: {"type":"info","title":"vim","cwd":"/home/a"}  {"type":"exit","code":0}
//
// The page acks output once it has shown it; milli stops reading the terminal while more
// than highWater bytes are unacked, so a flood (`yes`) can't swamp the page.

// CloseTaken is the close code when another page took the terminal over.
const CloseTaken websocket.StatusCode = 4001

// attachment is the page connected to a terminal (one at a time).
type attachment struct {
	client  string
	out     chan []byte
	ctrl    chan []byte
	pending atomic.Int64
	acked   chan struct{} // signalled when acks arrive
	gone    chan struct{}
	once    sync.Once
}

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
		}
	}
	a.pending.Add(int64(len(data)))
	select {
	case a.out <- data:
	case <-a.gone:
	}
}

// control queues a control message; dropped if the page isn't reading them.
func (a *attachment) control(msg []byte) {
	select {
	case a.ctrl <- msg:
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

// attach connects a page, replacing any other, and returns the output to replay.
func (s *Session) attach(client string) (*attachment, []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.att != nil {
		s.att.detach()
	}
	a := newAttachment(client)
	s.att = a
	return a, append([]byte(nil), s.history...)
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

func infoMessage(title, cwd string) []byte {
	b, _ := json.Marshal(map[string]string{"type": "info", "title": title, "cwd": cwd})
	return b
}

// maxFrame is the most output sent in one message (several reads are joined up to it).
const maxFrame = 256 << 10

// Serve connects a page to the terminal until either goes away.
func (s *Session) Serve(ctx context.Context, conn *websocket.Conn, client string) {
	conn.SetReadLimit(1 << 20)
	a, history := s.attach(client)
	defer s.release(a)
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	// Writer: the recent output, then live output and control messages.
	writeDone := make(chan struct{})
	go func() {
		defer close(writeDone)
		defer cancel()
		write := func(typ websocket.MessageType, b []byte) bool {
			return conn.Write(ctx, typ, b) == nil
		}
		title, cwd := s.Info()
		if !write(websocket.MessageText, infoMessage(title, cwd)) {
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
				conn.Close(CloseTaken, "the terminal is open in another tab")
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
				msg, _ := json.Marshal(map[string]any{"type": "exit", "code": s.ExitCode()})
				write(websocket.MessageText, msg)
				conn.Close(websocket.StatusNormalClosure, "exited")
				return
			case <-ctx.Done():
				return
			}
		}
	}()

	// Reader: keystrokes, size, acks.
	for {
		typ, data, err := conn.Read(ctx)
		if err != nil {
			break
		}
		if typ == websocket.MessageBinary {
			_ = s.Write(data)
			continue
		}
		var msg struct {
			Type  string `json:"type"`
			Cols  int    `json:"cols"`
			Rows  int    `json:"rows"`
			Bytes int64  `json:"bytes"`
		}
		if json.Unmarshal(data, &msg) != nil {
			continue
		}
		switch msg.Type {
		case "resize":
			_ = s.Resize(msg.Cols, msg.Rows)
		case "ack":
			a.ack(msg.Bytes)
		}
	}
	cancel()
	<-writeDone
	conn.CloseNow()
}
