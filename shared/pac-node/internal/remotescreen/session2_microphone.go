package remotescreen

import (
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/screen"
)

// Protected by session2.mu. The controller never supplies a route, device UID
// or permission bit. An odd generation denotes an enabled playback interval.
type microphoneState struct {
	packets          chan screen.MicrophonePacket
	allowed, offered bool
	epoch            uint64
	next, rateUntil  time.Time
	count            int
}

func (s *session2) microphoneID() uint64 {
	if s.mic.allowed && s.canControl && s.mic.epoch&1 != 0 {
		return s.mic.epoch
	}
	return 0
}

func (s *session2) onMicrophonePermission(allowed bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopped || s.mic.packets == nil || s.mic.allowed == allowed {
		return
	}
	if allowed {
		// A local grant must precede any remote input and cannot be renewed.
		if !s.active && !s.downgraded && s.opts.Control && s.opts.Microphone {
			s.mic.allowed = true
		}
		return
	}
	s.revokeMicrophone()
	s.push(s.nextConfig())
}

func (s *session2) revokeMicrophone() {
	if !s.mic.allowed {
		return
	}
	s.mic.allowed = false
	if s.active && s.mic.offered {
		s.setMicrophone(false)
	}
}

func (s *session2) setMicrophone(enabled bool) {
	if (s.mic.epoch&1 != 0) != enabled {
		s.mic.epoch++
		for len(s.mic.packets) > 0 {
			select {
			case <-s.mic.packets:
			default:
			}
		}
	}
	s.send(map[string]any{"type": "microphone_state", "available": s.mic.allowed, "enabled": enabled})
}

func (s *session2) receiveMicrophone(data []byte) error {
	now := time.Now()
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(data) != MicrophoneBytes || !s.mic.offered {
		return &ProtocolError{"unexpected microphone packet"}
	}
	// Drop jitter bursts above 50 packets/s (up to three at once). Sustained
	// abuse closes the stream instead of continually allocating and dropping.
	if !now.Before(s.mic.rateUntil) {
		s.mic.rateUntil, s.mic.count = now.Add(time.Second), 0
	}
	s.mic.count++
	if s.mic.count > 100 {
		return &ProtocolError{"microphone rate exceeded"}
	}
	id := s.microphoneID()
	if id == 0 || !s.active || s.stopped || s.ctx.Err() != nil {
		return nil // packets in flight during a mute, downgrade or local revocation
	}
	const interval = 20 * time.Millisecond
	if s.mic.next.Before(now.Add(-2 * interval)) {
		s.mic.next = now.Add(-2 * interval)
	}
	if s.mic.next.After(now) {
		return nil
	}
	s.mic.next = s.mic.next.Add(interval)
	packet := screen.MicrophonePacket{ID: id, At: now, PCM: data}
	select {
	case s.mic.packets <- packet:
		return nil
	default:
	}
	select {
	case <-s.mic.packets:
	default:
	}
	s.mic.packets <- packet // one producer, only the output worker can remove a packet
	return nil
}
