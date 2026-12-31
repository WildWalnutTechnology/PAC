package screen

import (
	"errors"
	"slices"
	"time"
)

// shareVideo 是带参考帧的硬件编码通路：自己采集桌面、缩放并编码，编好的帧从另一个线程交出来。
// 除了交出帧的回调，方法都在同一个 goroutine 上调用。
type shareVideo interface {
	// Next 最多等 wait，返回要编码的画面是否变了。
	Next(cfg StreamConfig, wait time.Duration) (bool, error)
	// Encode 把最近的画面送进编码器。硬件里的帧还没编完时返回 false，这张画面没有送进去。
	Encode(cfg StreamConfig, key bool) (bool, error)
	// Close 之后不再交出帧。
	Close()
}

const (
	// 画面静止后隔 150 毫秒补一次细节，共 3 次，和 macOS 相同。
	videoRefineDelay  = 150 * time.Millisecond
	videoRefinePasses = 3
	// 桌面一变采集就返回。这个上限只决定多久看一次新配置和关键帧请求。
	videoIdleWait = 16 * time.Millisecond
	videoBusyWait = 4 * time.Millisecond
	// 出错后隔了这么久才再次出错，算显卡重置之类的偶发情况，重建后继续。
	videoRetryAfter = 10 * time.Second
	// 编码器连续这么久不收画面，算卡死。没有帧在途时，编码器自己发现不了。
	videoStall = 2 * time.Second
)

// videoPump 决定每一刻要不要编码：画面变了按帧率编，会话忙时跳过，静止时补细节，
// 新的 stream 和控制端的请求发关键帧。
type videoPump struct {
	video    shareVideo
	cfg      StreamConfig // 最近一次送进编码器的配置
	started  bool         // 送过帧
	display  Display
	ready    bool // 采到过 display 的画面
	dirty    bool // 最近的画面还没编
	refined  int
	due      time.Time // 按帧率，下一帧最早什么时候送
	refineAt time.Time
	// refusedAt：编码器从什么时候起一直不收画面。零值是最近一次收了，或者没有要送的。
	refusedAt time.Time
}

func (p *videoPump) step(cfg StreamConfig, s *ShareSession, now func() time.Time) error {
	if cfg.Display != p.display {
		p.display, p.ready = cfg.Display, false // 不能把上一块显示器的画面当成新的
	}
	if p.started && cfg.ShowsCursor != p.cfg.ShowsCursor {
		p.dirty = true
	}
	key := !p.started || cfg.Seq != p.cfg.Seq || cfg.Keyframe != p.cfg.Keyframe
	wait := videoIdleWait
	switch {
	case key || p.dirty:
		wait = min(max(p.due.Sub(now()), time.Millisecond), videoBusyWait)
	case p.refined < videoRefinePasses:
		wait = min(max(p.refineAt.Sub(now()), videoBusyWait), videoIdleWait)
	}
	changed, err := p.video.Next(cfg, wait)
	if err != nil {
		return err
	}
	if changed {
		// 上一张还没送进编码器就被换掉。只有编码器不收才算，等流控时 refusedAt 是零值。
		if p.dirty && !p.refusedAt.IsZero() && s.Skipped != nil {
			s.Skipped()
		}
		p.ready, p.dirty, p.refined = true, true, 0
	}
	if !p.ready {
		return nil
	}
	at := now()
	refining := false
	switch {
	case key: // 没有关键帧控制端什么都解不了，不等流控
	case p.dirty:
		if at.Before(p.due) || s.Blocked(false) {
			p.refusedAt = time.Time{}
			return nil
		}
	default:
		if p.refined >= videoRefinePasses || at.Before(p.refineAt) || s.Blocked(true) {
			p.refusedAt = time.Time{}
			return nil
		}
		refining = true
	}
	sent, err := p.video.Encode(cfg, key)
	if err != nil {
		return err
	}
	if !sent {
		if p.refusedAt.IsZero() {
			p.refusedAt = at
		} else if at.Sub(p.refusedAt) > videoStall {
			return errors.New("the encoder stopped accepting pictures")
		}
		return nil
	}
	p.refusedAt = time.Time{}
	if refining {
		p.refined++
	}
	interval := time.Second / time.Duration(max(1, cfg.FPS))
	// 按帧率排期，允许屏幕刷新早晚一点；落后时不攒着连发。
	if earliest := at.Add(-interval / 4); p.due.Before(earliest) {
		p.due = earliest
	}
	p.due = p.due.Add(interval)
	p.refineAt = at.Add(videoRefineDelay)
	p.cfg, p.started, p.dirty = cfg, true, false
	return nil
}

// pendingFrame 是送进编码器、还没出来的一帧。
type pendingFrame struct {
	stamp     int64 // 100 纳秒，编码器带回来认帧
	frame     Frame
	submitted time.Time
}

// 有的驱动把时间戳换成 90 kHz 再换回来，差十几微秒。送入的时间戳至少隔 stampSpacing，
// 编出来的相差不到一半就是同一帧。
const stampSpacing = 1000 // 100 纳秒

// takePending 取出时间戳是 stamp 的那一帧。编码器可以丢帧，排在它前面的都不会再出来。
func takePending(pending *[]pendingFrame, stamp int64) (pendingFrame, bool) {
	for i, f := range *pending {
		if d := stamp - f.stamp; -stampSpacing/2 < d && d < stampSpacing/2 {
			*pending = slices.Delete(*pending, 0, i+1)
			return f, true
		}
	}
	return pendingFrame{}, false
}
