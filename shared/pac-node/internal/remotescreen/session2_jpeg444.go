package remotescreen

import (
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/screen"
)

const (
	jpeg444Edge     = 1920
	jpeg444FPS      = 5
	jpeg444MaxBytes = 2 << 20
	jpeg444Bitrate  = 24_000_000
)

// The temporary setting is not a new codec or quality tier. Remember the
// user's actual selection (including Auto) independently of the last frame.
type jpeg444Mode struct {
	codec   screen.VideoCodec
	quality screen.Quality
	auto    *screen.AutoQuality
	bytes   int64
	busy    bool
	badRun  int
}

func (s *session2) configureJPEG444(m control2, codec screen.VideoCodec, quality screen.Quality) {
	if m.Codec != nil || m.Quality != nil || m.Limits != nil {
		s.jpeg444Limited = false
	}
	if codec != screen.CodecJPEG || quality != screen.QualityOriginal || (m.JPEG444 != nil && !*m.JPEG444) {
		s.jpeg444 = nil
		return
	}
	// A separate, post-ack request is required. Never infer opt-in from the
	// current Auto tier, a previous connection or the original JPEG preset.
	if s.jpeg444 == nil && m.JPEG444 != nil && *m.JPEG444 && s.jpeg444Capable &&
		s.active && s.jpegAckRequested && s.ackWindow.Load() > 0 && s.ackOn.Load() {
		s.jpeg444 = &jpeg444Mode{codec: s.codec, quality: s.quality, auto: s.auto}
		s.jpeg444Limited = false
	}
}

func (s *session2) fallbackJPEG444() {
	mode := s.jpeg444
	s.jpeg444 = nil
	s.codec, s.quality, s.auto = mode.codec, mode.quality, mode.auto
	// Do not turn an overloaded 5 fps JPEG stream into 4K at 30 fps.
	// Explicitly selecting a normal tier or limits again clears this guard.
	s.jpeg444Limited = s.codec == screen.CodecJPEG && s.quality == screen.QualityOriginal
	s.push(s.nextConfig())
}

// Check every frame before it can be announced as 4:4:4. An oversized
// native frame is reported as empty to avoid copying its payload into Go.
func (s *session2) acceptJPEG444(f screen.Frame) bool {
	if s.jpeg444 == nil || f.Seq != s.cfg.Seq {
		return false
	}
	if f.Codec != screen.CodecJPEG || !f.Key || f.Width != s.cfg.Width || f.Height != s.cfg.Height ||
		len(f.Data) > jpeg444MaxBytes || !screen.JPEG444(f.Data, f.Width, f.Height) {
		s.fallbackJPEG444()
		return false
	}
	s.jpeg444.bytes += int64(len(f.Data))
	return true
}

func (s *session2) adjustJPEG444(encode float64, delay time.Duration) {
	mode := s.jpeg444
	// Quiet screens need no refresh. A missing first frame, a blocked writer
	// or sustained high output on a moving picture warrants a manual retry.
	busy := mode.busy || !s.announced || s.shown.Seq != s.cfg.Seq ||
		encode > 1000/jpeg444FPS || delay > 500*time.Millisecond ||
		float64(mode.bytes)*8 > jpeg444Bitrate*s.sys.StatsInterval.Seconds()
	mode.busy, mode.bytes = false, 0
	if !busy {
		mode.badRun = 0
		return
	}
	mode.badRun++
	if mode.badRun >= 2 {
		s.fallbackJPEG444()
	}
}
