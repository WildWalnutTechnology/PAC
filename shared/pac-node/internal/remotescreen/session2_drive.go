package remotescreen

import (
	"context"
	"encoding/base64"
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/folderdrive"
)

// A mapping never carries paths or directory names in the request direction.
// Permission, the request table and the one active share are guarded by the session lock.
type driveSession struct {
	id      uint32
	ctx     context.Context
	cancel  context.CancelFunc
	done    chan struct{}
	next    uint32
	pending map[uint32]chan []byte
}

func (s *session2) driveAllowed() bool {
	return s.sys.Mount != nil && s.opts.Window == 0 && s.canControl && !s.downgraded && !s.stopped
}

func (s *session2) driveMount(m control2) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if m.Share == 0 {
		return
	}
	if m.Action == "remove" {
		if d := s.drive; d != nil && m.Share == d.id {
			d.cancel()
		}
		return
	}
	if m.Action != "add" || !s.active || !s.driveAllowed() || s.drive != nil {
		if s.drive == nil || s.drive.id != m.Share {
			s.send(map[string]any{"type": "drive_state", "share": m.Share, "state": "failed"})
		}
		return
	}
	ctx, cancel := context.WithCancel(s.ctx)
	d := &driveSession{id: m.Share, ctx: ctx, cancel: cancel, done: make(chan struct{}), pending: make(map[uint32]chan []byte)}
	s.drive = d
	go func() {
		defer close(d.done)
		defer cancel()
		run := func(ctx context.Context, q folderdrive.Query) ([]byte, error) { return s.driveRequest(ctx, d, q) }
		err := folderdrive.Run(ctx, s.sys.Mount, run, func(label string) {
			s.mu.Lock()
			defer s.mu.Unlock()
			if s.drive == d && s.driveAllowed() && ctx.Err() == nil {
				s.send(map[string]any{"type": "drive_state", "share": d.id, "state": "mounted", "label": label})
				s.sys.Record("read-only folder mounted")
			}
		})
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.drive != d {
			return
		}
		s.drive = nil
		state := "closed"
		if err != nil && ctx.Err() == nil {
			state = "failed"
		}
		if s.ctx.Err() == nil && s.driveAllowed() {
			s.send(map[string]any{"type": "drive_state", "share": d.id, "state": state})
		}
		s.sys.Record("read-only folder " + state)
	}()
}

func (s *session2) driveRequest(ctx context.Context, d *driveSession, q folderdrive.Query) ([]byte, error) {
	s.mu.Lock()
	if !q.Valid() || !s.driveAllowed() || s.drive != d || len(d.pending) >= 8 || d.ctx.Err() != nil || ctx.Err() != nil {
		s.mu.Unlock()
		return nil, folderdrive.ErrDenied
	}
	d.next++
	if d.next == 0 {
		d.next++
	}
	id := d.next
	response := make(chan []byte, 1)
	d.pending[id] = response
	s.send(map[string]any{"type": "drive_request", "share": d.id, "request": id, "query": q})
	s.mu.Unlock()
	defer func() { s.mu.Lock(); delete(d.pending, id); s.mu.Unlock() }()
	timer := time.NewTimer(10 * time.Second)
	defer timer.Stop()
	select {
	case data := <-response:
		if len(data) > 0 && ctx.Err() == nil && d.ctx.Err() == nil {
			return data, nil
		}
	case <-ctx.Done():
	case <-d.ctx.Done():
	case <-timer.C:
	}
	return nil, folderdrive.ErrDenied
}

func (s *session2) driveReply(m control2) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d := s.drive
	if d == nil || d.id != m.Share || !s.driveAllowed() || d.ctx.Err() != nil {
		return
	}
	out := d.pending[m.Request]
	if out == nil {
		return
	}
	var data []byte
	if len(m.Payload) <= base64.StdEncoding.EncodedLen(folderdrive.Block) {
		if b, err := base64.StdEncoding.Strict().DecodeString(m.Payload); err == nil && len(b) <= folderdrive.Block {
			data = b
		}
	}
	select {
	case out <- data:
	default:
	}
}
