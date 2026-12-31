package screen

import (
	"context"
	"errors"
	"image"
	"sync"
	"time"
)

// An active desktop can have no newer presentation. In that case skip the
// encode and all callbacks, without treating the session as disconnected.
var errDesktopUnchanged = errors.New("desktop unchanged")

// polledShare 是通用共享（share_generic.go）用到的平台能力，测试里换成替身。
type polledShare struct {
	consent        func(context.Context, ShareConsentRequest) (ShareConsentResult, error)
	indicator      func(peer string, control bool, stop func()) ShareIndicator
	configureSound func(StreamConfig)
	capture        func(Display) (image.Image, error)
	// captureScaled 的最后一个参数是要不要把本机光标画进画面（StreamConfig.ShowsCursor）。
	captureScaled func(Display, int, int, bool) (image.Image, error)
	// An attended session never opens the grant store. Its platform checks
	// authorization and the local stop control before and after every capture.
	attended func() error
	// video 打开硬件 H.264 通路，编好的帧交给 emit（在别的线程上）。为 nil 时改用同步编码器。
	video func(emit func(Frame)) (shareVideo, error)
	now   func() time.Time
}

// attendedInterval 是硬件通路空转时多久核对一次授权。每一帧交出去之前总是另外核对。
const attendedInterval = 33 * time.Millisecond

// run 先确认（已信任时跳过），再按帧率截图、缩放、编码，直到 ctx 结束、本机停止或授权被撤销。
func (p polledShare) run(ctx context.Context, s ShareSession) error {
	stopOnce := sync.OnceFunc(s.Stop)
	defer stopOnce()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	var trust shareTrust
	if p.attended == nil {
		trust = openShareTrust(s.Identity, s.Peer)
	}
	bound := trust.id != ""
	control := s.Control
	remember := false
	if !trust.allows(s.Control) {
		res, err := p.consent(ctx, ShareConsentRequest{
			Peer: s.Peer, OffersControl: s.Control, Display: s.Config.Display, Bound: bound,
			StoreUnavailable: !bound && (s.Identity.StoreUnavailable || s.Identity.grantID() != ""),
		})
		if err != nil {
			return err
		}
		control = s.Control && res.Control
		remember = bound && res.Remember
	}
	if ctx.Err() != nil {
		return nil
	}
	indicator := p.indicator(s.Peer, control, func() {
		cancel(nil)
		// Stop writer and input immediately even if an attended frame is still
		// encoding. Frames captured after cancellation are discarded below.
		if p.attended != nil {
			stopOnce()
		}
	})
	if indicator == nil {
		return errors.New("无法显示停止共享控件。")
	}
	defer indicator.Close()
	defer stopOnce()

	cfg := s.Config
	// 硬件编码的帧来自另一个线程：ready、control 都在 mu 下。
	var mu sync.Mutex
	ready := false
	var lastCaptureMs int64
	// deliver 在每一帧离开设备前核对授权。
	deliver := func(frame Frame) error {
		mu.Lock()
		defer mu.Unlock()
		if ctx.Err() != nil {
			return nil
		}
		if p.attended != nil {
			if err := p.attended(); err != nil {
				return err
			}
		}
		if !ready {
			if remember && !trust.remember(control) {
				return errors.New("无法记住授权，请重新连接并取消勾选记住权限。")
			}
			ready = true
			s.Ready(control)
		}
		if ctx.Err() == nil {
			// 控制端的 H.264 解码器用它认帧，补帧和紧挨着的关键帧也不能重复。
			frame.CaptureMs = max(frame.CaptureMs, lastCaptureMs+1)
			lastCaptureMs = frame.CaptureMs
			s.Frame(frame)
		}
		return nil
	}
	isReady := func() bool {
		mu.Lock()
		defer mu.Unlock()
		return ready
	}

	var encoder FrameEncoder
	var video shareVideo
	var pump videoPump
	closeEncoders := func() {
		if encoder != nil {
			encoder.Close()
			encoder = nil
		}
		if video != nil {
			video.Close()
			video = nil
		}
	}
	defer func() { closeEncoders() }()
	undelivered := make(chan error, 1)
	emit := func(frame Frame) {
		if err := deliver(frame); err != nil {
			select {
			case undelivered <- err:
			default:
			}
		}
	}
	var videoFailed bool // 等会话换成低帧率、其他编码或 JPEG。
	var videoRetried time.Time
	var lastCheck, lastAttended time.Time
	misses := 0
	for {
		if ctx.Err() != nil {
			return nil
		}
		started := p.now()
		hardware := p.video != nil && cfg.Codec == CodecH264
		if p.attended != nil && (!hardware || started.Sub(lastAttended) >= attendedInterval) {
			if err := p.attended(); err != nil {
				return err
			}
			lastAttended = started
		}
		if bound && started.Sub(lastCheck) >= 500*time.Millisecond {
			lastCheck = started
			if trust.revoked() {
				return errors.New("这台设备已撤销此控制端的授权。")
			}
		}
		wait := time.Second / time.Duration(max(1, cfg.FPS))
		switch {
		case videoFailed && cfg.Codec == CodecH264:
		case hardware:
			var err error
			if video == nil {
				if video, err = p.video(emit); err == nil {
					pump = videoPump{video: video}
				} else {
					video = nil
				}
			}
			if err == nil {
				err = pump.step(cfg, &s, p.now)
				wait = 0 // step 自己等过了
			}
			if err != nil {
				closeEncoders()
				if p.attended != nil {
					if err := p.attended(); err != nil {
						return err
					}
				}
				// 显卡重置、驱动更新后重建一次。接连失败，或者从来没编出过画面，就换成 JPEG，会话继续。
				if failed := p.now(); isReady() && failed.Sub(videoRetried) >= videoRetryAfter {
					videoRetried = failed
				} else if s.CodecFailed == nil {
					return err
				} else {
					videoFailed = true
					s.CodecFailed(CodecH264, &VideoFailure{Config: cfg, Cause: err})
				}
			}
		default:
			if encoder == nil {
				var err error
				if encoder, err = NewFrameEncoder(cfg.Codec); err != nil {
					return err
				}
			}
			if !isReady() || s.Busy == nil || !s.Busy() {
				frame, err := p.frame(cfg, encoder)
				if err == errDesktopUnchanged {
					// Poll again near a refresh boundary, then return to the
					// normal interval on an idle desktop.
					misses++
					if misses <= 3 {
						wait = min(wait, 2*time.Millisecond)
					}
				} else if failure, ok := err.(*VideoFailure); ok && s.CodecFailed != nil {
					closeEncoders()
					videoFailed = true
					s.CodecFailed(CodecH264, failure)
				} else if err != nil {
					return err
				}
				if frame != nil {
					misses = 0
					if err := deliver(*frame); err != nil {
						return err
					}
				}
			}
		}
		if wait > 0 {
			wait = max(wait-p.now().Sub(started), time.Millisecond)
		}
		timer := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil
		case err := <-undelivered:
			timer.Stop()
			return err
		case next, ok := <-s.Changes:
			timer.Stop()
			if !ok {
				return nil
			}
			if next.Codec != cfg.Codec || next.AV1 != cfg.AV1 || next.HEVC != cfg.HEVC || (videoFailed && next.Seq != cfg.Seq) {
				// Only the failed format is unavailable. A fresh H.264 encoder
				// may still work after an optional driver fails.
				videoFailed = false
				closeEncoders()
			}
			mu.Lock()
			downgraded := control && !next.Control
			if downgraded {
				control = false // 只能从控制降到查看
			}
			mu.Unlock()
			if downgraded {
				indicator.Update(false)
			}
			if p.configureSound != nil {
				p.configureSound(next)
			}
			cfg = next
		case <-timer.C:
		}
	}
}

// frame 截一帧、缩到配置的大小、编码。超过 MaxBytes 的帧丢掉（返回 nil）。
func (p polledShare) frame(cfg StreamConfig, encoder FrameEncoder) (*Frame, error) {
	captured := p.now()
	w, h := cfg.Width, cfg.Height
	if w <= 0 || h <= 0 {
		// 协议 1：显示器的点，长边 1440。
		w, h = FrameSize(int(cfg.Display.Width), int(cfg.Display.Height), 1440)
	}
	var img image.Image
	var err error
	if p.captureScaled != nil {
		img, err = p.captureScaled(cfg.Display, w, h, cfg.ShowsCursor)
	} else {
		img, err = p.capture(cfg.Display)
	}
	if err != nil {
		return nil, err
	}
	small := Resize(img, w, h)
	encodeStart := p.now()
	data, key, err := encoder.Encode(small, cfg)
	if err != nil {
		// The optional software AVC path can fail at the requested size
		// despite passing its probe. Capture and consent errors stay fatal.
		if cfg.Codec == CodecH264 {
			return nil, &VideoFailure{Config: cfg, Cause: err}
		}
		return nil, err
	}
	if len(data) == 0 || (cfg.MaxBytes > 0 && len(data) > cfg.MaxBytes) {
		if !key || cfg.Codec != CodecJPEG || cfg.JPEGQuality != 1 {
			return nil, nil
		}
		// An empty 4:4:4 frame tells the session to restore its previous
		// settings now. Never forward a partial picture or wait for a timeout.
		data = nil
	}
	return &Frame{
		Seq: cfg.Seq, Codec: cfg.Codec, Key: key, Width: w, Height: h, CaptureMs: captured.UnixMilli(),
		EncodeMs: float64(p.now().Sub(encodeStart).Microseconds()) / 1000, Data: data,
	}, nil
}
