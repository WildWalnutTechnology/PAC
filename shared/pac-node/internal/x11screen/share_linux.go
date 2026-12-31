//go:build linux

package x11screen

import (
	"context"
	"image"
	"time"
	"unsafe"

	"github.com/wuzihuang/pac/pac-node/internal/screen"
)

const (
	// busyPoll: while the session cannot send, look again this often for the moment it can.
	busyPoll = 4 * time.Millisecond
	// Paint-over: once the screen settles, the last picture is encoded again a few times so the
	// detail the rate control skipped while it moved fills in (H.264 only).
	refineDelay  = 150 * time.Millisecond
	refinePasses = 3
)

// Share runs one protocol 2 share of the desktop: no local consent (the Agent 电脑 belongs to the
// cloud computer), frames only when the screen changes, at most cfg.FPS a second.
func (d *Desktop) Share(ctx context.Context, s screen.ShareSession) error {
	r := runner{d: d, s: s, cfg: s.Config, keyframeSeen: s.Config.Keyframe}
	defer r.closeEncoder()
	interval := func() time.Duration { return time.Second / time.Duration(max(1, r.cfg.FPS)) }
	dirty, force := true, false
	refineLeft := 0
	var last, refineAt time.Time
	timer := time.NewTimer(time.Hour)
	defer timer.Stop()
	for {
		now := time.Now()
		wait := time.Duration(-1)
		switch {
		case dirty || force:
			wait = max(0, last.Add(interval()).Sub(now))
		case refineLeft > 0:
			wait = max(0, refineAt.Sub(now))
		}
		var fire <-chan time.Time
		if wait >= 0 {
			timer.Reset(wait)
			fire = timer.C
		}
		select {
		case <-ctx.Done():
			return nil
		case c, ok := <-s.Changes:
			if !ok {
				return nil
			}
			if c.Keyframe != r.keyframeSeen {
				r.keyframeSeen = c.Keyframe
				force = true
			}
			if c.Seq != r.cfg.Seq {
				dirty = true // new size, codec or quality: a new picture under the new Seq
			}
			r.cfg = c
		case <-d.Changed:
			dirty = true
		case <-fire:
			now = time.Now()
			if (dirty || force) && !now.Before(last.Add(interval())) {
				if !force && s.Blocked(false) {
					r.lastWanted = now                    // waiting for the link is not idle time
					last = now.Add(busyPoll - interval()) // look again in busyPoll
					continue
				}
				if err := r.emit(force); err != nil {
					return err
				}
				// 编码期间屏幕又变了，而且已经过了该采下一帧的时刻。
				if s.Skipped != nil && len(d.Changed) > 0 && time.Since(now) > interval() {
					s.Skipped()
				}
				dirty, force, last = false, false, frameAnchor(last, now, interval())
				refineLeft, refineAt = 0, now.Add(refineDelay)
				if r.cfg.Codec == screen.CodecH264 {
					refineLeft = refinePasses
				}
			} else if !dirty && refineLeft > 0 && !now.Before(refineAt) {
				if s.Blocked(true) {
					refineAt = now.Add(20 * time.Millisecond) // wait without using up a pass
					continue
				}
				if err := r.emit(false); err != nil {
					return err
				}
				refineLeft--
				refineAt = now.Add(refineDelay)
			}
		}
		if !timer.Stop() {
			select {
			case <-timer.C:
			default:
			}
		}
	}
}

// Keep a stable cadence during continuous animation. Relative sleeps add the
// scheduler's wake-up delay to every frame. Correct at most 2 ms, and never
// accumulate debt across an idle desktop, slow capture or blocked network.
func frameAnchor(last, now time.Time, period time.Duration) time.Time {
	due := last.Add(period)
	if late := now.Sub(due); late >= 0 && late <= min(2*time.Millisecond, period/8) {
		return due
	}
	return now
}

type runner struct {
	d            *Desktop
	s            screen.ShareSession
	cfg          screen.StreamConfig
	keyframeSeen uint64
	ready        bool
	enc          *encoder
	encCfg       encoderConfig
	lastWanted   time.Time // when a picture was last encoded or had to wait
}

func (r *runner) closeEncoder() {
	if r.enc != nil {
		r.enc.close()
		r.enc = nil
	}
}

// emit captures, encodes and hands on one frame.
func (r *runner) emit(force bool) error {
	f, err := r.d.Capture()
	if err != nil {
		return err
	}
	if r.cfg.ShowsCursor {
		r.d.DrawCursor(f)
	}
	w, h := r.cfg.Width, r.cfg.Height
	if w <= 0 || h <= 0 {
		w, h = f.Width, f.Height
	}
	captured := time.Now()
	var data []byte
	key := true
	switch r.cfg.Codec {
	case screen.CodecH264:
		w, h = max(16, w&^1), max(16, h&^1)
		want := encoderConfig{srcW: f.Width, srcH: f.Height, dstW: w, dstH: h, fps: max(1, r.cfg.FPS), kbps: max(250, r.cfg.BitrateKbps)}
		if r.enc == nil || r.encCfg.srcW != want.srcW || r.encCfg.srcH != want.srcH || r.encCfg.dstW != want.dstW ||
			r.encCfg.dstH != want.dstH || r.encCfg.fps != want.fps {
			r.closeEncoder()
			if r.enc, err = openEncoder(want); err != nil {
				return err
			}
			r.encCfg = want
			force = true
		} else if want.kbps != r.encCfg.kbps {
			if err := r.enc.setBitrate(want.kbps, 1); err != nil {
				return err
			}
			r.encCfg.kbps = want.kbps
		}
		idle := min(captured.Sub(r.lastWanted), time.Duration(r.cfg.IdleCreditMs)*time.Millisecond)
		r.lastWanted = captured
		out, isKey, err := r.enc.encode(uintptr(unsafe.Pointer(&f.Pixels[0])), f.Stride, force, idle)
		if err != nil {
			return err
		}
		data, key = append([]byte(nil), out...), isKey
	default:
		img := bgrxImage(f)
		if w != f.Width || h != f.Height {
			img = screen.Resize(img, w, h)
		}
		q := int(r.cfg.JPEGQuality*100 + 0.5)
		if data, err = screen.EncodeJPEG(img, max(1, min(100, q))); err != nil {
			return err
		}
	}
	if len(data) == 0 || (r.cfg.MaxBytes > 0 && len(data) > r.cfg.MaxBytes) {
		return nil
	}
	if !r.ready {
		r.ready = true
		r.s.Ready(r.s.Control)
	}
	r.s.Frame(screen.Frame{
		Seq: r.cfg.Seq, Codec: r.cfg.Codec, Key: key, Width: w, Height: h,
		CaptureMs: captured.UnixMilli(), EncodeMs: float64(time.Since(captured).Microseconds()) / 1000, Data: data,
	})
	return nil
}

// bgrxImage copies a BGRX frame into RGBA.
func bgrxImage(f Frame) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, f.Width, f.Height))
	for y := 0; y < f.Height; y++ {
		src := f.Pixels[y*f.Stride : y*f.Stride+f.Width*4]
		dst := img.Pix[y*img.Stride : y*img.Stride+f.Width*4]
		for x := 0; x < len(src); x += 4 {
			dst[x], dst[x+1], dst[x+2], dst[x+3] = src[x+2], src[x+1], src[x], 255
		}
	}
	return img
}
