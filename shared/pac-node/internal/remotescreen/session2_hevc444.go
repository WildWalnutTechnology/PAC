package remotescreen

import (
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/screen"
)

// hevc444Mode 是用户手动打开的 HEVC 4:4:4。它不是新的编码或档位：画质、尺寸照旧，
// 跟不上时设备自己退回 4:2:0，不会再自动打开。
type hevc444Mode struct {
	on     bool
	busy   bool // 控制端报告丢帧或解码过慢
	badRun int
	// keyWanted：要过关键帧而编码器还没给出。它一直编不出关键帧时，之后的画面都发不了。
	keyWanted bool
}

// configureHEVC444 在 mu 内调用，返回开关是否变了。只有往返很短的直连、已协商绘制确认
// （否则看不出拥塞）并且正用 H.264 通道时才接受。
func (s *session2) configureHEVC444(want *bool) bool {
	was := s.hevc444.on
	on := was
	if want != nil {
		on = *want
	}
	if !was {
		on = on && s.hevc444Capable && s.active && s.jpegAckRequested && s.ackWindow.Load() > 0 && s.shortPath()
	}
	on = on && s.codec == screen.CodecH264
	if on != was {
		s.hevc444 = hevc444Mode{on: on}
	}
	return on != was
}

func (s *session2) fallbackHEVC444(reason string) {
	s.hevc444 = hevc444Mode{}
	s.sys.Record("share settings: hevc444 false (" + reason + ")")
	s.push(s.nextConfig())
}

// adjustHEVC444 每个统计周期检查一次，连续两次跟不上就退回 4:2:0。返回真时本周期不再调整画质：
// 先去掉多出来的色度，仍然不够再由自动档降档。
func (s *session2) adjustHEVC444(encode float64, blocked time.Duration) bool {
	bad := s.hevc444.busy || blocked >= s.sys.StatsInterval/4 || s.encodeLate ||
		encode > 2000/float64(max(1, s.cfg.FPS)) || s.hevc444.keyWanted || !s.announced || s.shown.Seq != s.cfg.Seq || !s.shortPath()
	s.hevc444.busy = false
	if !bad {
		s.hevc444.badRun = 0
		return false
	}
	if s.hevc444.badRun++; s.hevc444.badRun >= 2 {
		s.fallbackHEVC444("overloaded")
	}
	return true
}
