package sshstream

import "time"

// A held listener buffers at most the frames its last wire may have carried
// plus one more window that no wire has seen. Past that a fresh login is
// cheaper for the device than the replay, and sshd is no longer left writing
// into a queue that nobody drains.
const holdWindow = 2 * Window

// EnableHold must be called before starting a listener's stream. A phone
// freezes its app in the background, and a frozen app cannot keep any wire
// alive, so a lost wire says nothing about the session. Keep the stream and
// what sshd writes into it for d instead of Grace. Resuming it still needs a
// newly authorized wire and the stream ID, exactly as within Grace.
func (s *Stream) EnableHold(d time.Duration) {
	if s.dial == nil {
		s.holdFor = d
	}
}

// Detached reports a held stream that is waiting for its device to return.
func (s *Stream) Detached() bool { return s.detached.Load() && s.ctx.Err() == nil }

// Suspend tells a device's stream that its process is about to be frozen. It
// closes the wire now, so the listener starts holding at once, and stops
// dialing. Resume starts one ordinary recovery, timed from the moment the
// process runs again rather than from clocks that kept counting while it
// could not. Neither does anything on a listener.
func (s *Stream) Suspend() { s.setSuspended(true) }

func (s *Stream) Resume() { s.setSuspended(false) }

func (s *Stream) setSuspended(suspended bool) {
	if s.dial == nil || s.suspended.Swap(suspended) == suspended {
		return
	}
	select {
	case s.lifecycle <- struct{}{}:
	default:
	}
}

// hold queues input read while no wire is attached. A frame no wire has
// carried can still grow, so hours of small keepalives fill a few frames
// instead of the window. It reports false once the budget is spent.
func (q *sshQueue) hold(data []byte) bool {
	for len(data) > 0 {
		if n := len(q.pending); n > 0 {
			last := &q.pending[n-1]
			if room := Payload - len(last.data); last.seq > q.highest && len(last.data) > 0 && room > 0 {
				if last.seq != q.packed {
					// Frames cut from one read share that read's array.
					last.data = append(make([]byte, 0, Payload), last.data...)
					q.packed = last.seq
				}
				take := min(room, len(data))
				last.data = append(last.data, data[:take]...)
				data = data[take:]
				continue
			}
		}
		if len(q.pending) >= holdWindow {
			return false
		}
		take := min(Payload, len(data))
		q.push(data[:take])
		data = data[take:]
	}
	return true
}
