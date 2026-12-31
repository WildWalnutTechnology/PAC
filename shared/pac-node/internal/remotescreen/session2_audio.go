package remotescreen

import "time"

type audioPacket struct {
	id  uint64
	at  time.Time
	pcm []byte
}

func (s *session2) audioID() uint64 {
	if id := s.audioEpoch.Load(); id%2 == 1 {
		return id
	}
	return 0
}

// Only the host can grant audio, before the controller has keyboard or mouse access.
func (s *session2) onAudioPermission(allowed bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopped || s.audioAllowed == allowed || (allowed && (!s.opts.Control || s.active)) {
		return
	}
	s.audioAllowed = allowed
	if s.active {
		s.setAudio(false)
		s.push(s.nextConfig())
	}
}

// Called under mu. Enqueue the state before allowing a new epoch to produce audio.
func (s *session2) setAudio(enabled bool) {
	changed := (s.audioID() != 0) != enabled
	if changed && !enabled {
		s.audioEpoch.Add(1)
	}
	s.send(map[string]any{"type": "audio_state", "available": s.audioAllowed, "enabled": enabled})
	if changed && enabled {
		s.audioEpoch.Add(1)
	}
}

// The capture queue never waits for the network. Replace the oldest pending chunk.
func (s *session2) onAudio(id uint64, pcm []byte) {
	if id == 0 || id != s.audioID() || len(pcm) == 0 || len(pcm)%2 != 0 || len(pcm) > MaxAudioBytes {
		return
	}
	// The video window can fill every round trip even on an uncongested link.
	// Audio uses its own bounded queue and a short playback deadline at write time.
	packet := audioPacket{id, time.Now(), pcm}
	select {
	case s.audio <- packet:
		return
	default:
	}
	select {
	case <-s.audio:
	default:
	}
	select {
	case s.audio <- packet:
	default:
	}
}
