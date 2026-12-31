package remotescreen

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"sync"
	"time"
)

// H264Transport takes v2 FrameVideo packets on a session-scoped writer. Its
// owner must close the writer on cancellation to interrupt a blocked write.
// The media transport owns congestion control and recovery: v2 sequence ACKs
// cannot account for packets lost or discarded by an independent media path.
type H264Transport struct {
	Out      io.Writer
	Feedback <-chan H264Feedback
	// Optional encrypted copies of keyboard and pointer events. Loss of
	// these messages must never stall the ordered PAC control connection.
	InputPackets <-chan []byte
	// In input-only mode there is no media writer. All video and frame
	// acknowledgements remain on PAC, even while the room is joining.
	InputOnly bool
	// Subscriber is the optional, single-room viewer ticket. It is sent
	// only over a verified direct channel after local sharing approval.
	Subscriber json.RawMessage
	// Renew waits for the next refresh, updates the local publisher, then
	// returns only the subscriber ticket for the approved direct session.
	Renew          func(context.Context) (json.RawMessage, error)
	writeMu        sync.Mutex
	MaxBitrateKbps int
	// Some media backends report a placeholder bitrate during initial
	// bandwidth probing. Apply their latest estimate when this interval ends.
	RateProbe time.Duration
}

// WritePacket keeps a multi-part video frame and SDK control messages from
// being interleaved on the same helper pipe.
func (v *H264Transport) WritePacket(kind byte, parts ...[]byte) error {
	v.writeMu.Lock()
	defer v.writeMu.Unlock()
	return WriteFrame(v.Out, kind, parts...)
}

func (s *session2) renewVideo() {
	for s.ctx.Err() == nil {
		ticket, err := s.sys.ExternalH264.Renew(s.ctx)
		if err != nil || len(ticket) == 0 {
			s.cancel(errors.New("external video renewal failed"))
			return
		}
		s.mu.Lock()
		if s.ctx.Err() != nil || s.stopped || !s.active {
			s.mu.Unlock()
			clear(ticket)
			return
		}
		ack := make(chan struct{})
		s.videoRenewAck = ack
		s.sys.Record("screen RTC publisher token updated")
		s.send(map[string]any{"type": "external_h264_renew", "subscriber": ticket})
		clear(ticket)
		s.mu.Unlock()
		select {
		case <-s.ctx.Done():
			return
		case <-time.After(12 * time.Second):
			s.cancel(errors.New("external video renewal timed out"))
			return
		case <-ack:
			s.sys.Record("screen RTC subscriber token updated")
		}
	}
}

// H264Feedback originates at the local video sender, never from control JSON.
// A zero bitrate leaves the last ceiling in effect. A nil channel disables
// feedback. Closing a live channel stops the session rather than leaking video
// onto the control connection.
type H264Feedback struct {
	Keyframe    bool
	BitrateKbps int
}

func (s *session2) videoFeedback(events <-chan H264Feedback) {
	probeFor := s.sys.ExternalH264.RateProbe
	var probe <-chan time.Time
	var pending int
	for {
		var event H264Feedback
		select {
		case <-s.ctx.Done():
			return
		case <-probe:
			probeFor, probe = 0, nil
			event.BitrateKbps = pending
		case update, ok := <-events:
			if !ok {
				s.cancel(errors.New("external H.264 transport stopped"))
				return
			}
			event = update
			if event.BitrateKbps > 0 && probeFor > 0 {
				if probe == nil {
					probe = time.After(probeFor)
				}
				pending, event.BitrateKbps = event.BitrateKbps, 0
				if !event.Keyframe {
					continue
				}
			}
		}
		s.mu.Lock()
		if event.BitrateKbps > 0 {
			s.videoKbps = max(250, event.BitrateKbps)
			s.push(s.nextConfig())
		}
		if event.Keyframe && s.active {
			s.requestKeyframe()
		}
		s.mu.Unlock()
	}
}
