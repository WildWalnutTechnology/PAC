package screen

import (
	"errors"
	"fmt"
	"time"
	"unsafe"
)

const (
	// 桌面复制中断后最多等这么久，还恢复不了就换回 GDI。
	duplicationGrace = 2 * time.Second
	// 刚开始复制时，第一帧可能还没有内容。
	duplicationWarmup = 200 * time.Millisecond
	probeTimeout      = 2500 * time.Millisecond
)

// winVideo 用 DXGI 桌面复制采集、显卡缩放、硬件编码。打开它的 goroutine 固定在一个线程上，直到 Close。
type winVideo struct {
	leave func()
	emit  func(Frame)

	gpu         *winGPU
	display     Display
	duplication *comObject // IDXGIOutputDuplication，中断后为空，等 Next 重建
	rotation    uint32
	openedAt    time.Time
	lostAt      time.Time
	warming     bool // 收到过一帧没有内容的首帧

	desktop    *comObject // 桌面最近的画面，方向未转正
	captured   time.Time
	composed   *comObject // 要画光标时，转正、缩放后的 BGRA
	scale, mix winScaler  // 桌面到编码器（或 composed）、composed 到编码器
	encoder    *winEncoder
}

func openWinVideo(emit func(Frame)) (*winVideo, error) {
	for _, proc := range [...]interface{ Find() error }{mfStartup, mfCreateDXGIManager, mfCreateAllocator, d3d11CreateDevice} {
		if err := proc.Find(); err != nil {
			return nil, err // 例如没装媒体功能包的 Windows N
		}
	}
	leaveCOM, err := enterCOM()
	if err != nil {
		return nil, err
	}
	hr, _, _ := mfStartup.Call(mfVersion, mfStartupLite)
	if err := comError("MFStartup", hr); err != nil {
		leaveCOM()
		return nil, err
	}
	return &winVideo{emit: emit, leave: func() {
		mfShutdown.Call()
		leaveCOM()
	}}, nil
}

func (v *winVideo) Close() {
	v.closeGPU()
	v.leave()
}

func (v *winVideo) closeEncoder() {
	if v.encoder != nil {
		v.encoder.close()
		v.encoder = nil
	}
}

func (v *winVideo) closeGPU() {
	v.closeEncoder()
	v.scale.close()
	v.mix.close()
	drop(&v.composed, &v.desktop, &v.duplication)
	v.gpu.close()
	v.gpu = nil
}

func (v *winVideo) openGPU(adapter *comObject, luid [2]uint32) (err error) {
	v.closeGPU()
	if v.gpu, err = openGPU(adapter, luid); err == nil {
		v.scale.gpu, v.mix.gpu = v.gpu, v.gpu
	}
	return err
}

// duplicate 开始复制 v.display。显示器换到另一块显卡时，设备和编码器都要重建。
func (v *winVideo) duplicate() error {
	leave, err := enterDesktop()
	if err != nil {
		return err
	}
	defer leave()
	adapter, output, luid, err := findOutput(v.display)
	if err != nil {
		return err
	}
	defer adapter.release()
	defer output.release()
	if v.gpu == nil || v.gpu.luid != luid {
		if err := v.openGPU(adapter, luid); err != nil {
			return err
		}
	}
	output1, err := output.query(&iidDXGIOutput1)
	if err != nil {
		return err
	}
	defer output1.release()
	if err := comError("DuplicateOutput", output1.call(vtOutput1DuplicateOutput, v.gpu.device.ptr(), uintptr(unsafe.Pointer(&v.duplication)))); err != nil {
		return err
	}
	var desc dxgiDuplicationDesc
	v.duplication.call(vtDuplicationGetDesc, uintptr(unsafe.Pointer(&desc)))
	v.rotation = processorRotation(desc.rotation)
	v.openedAt, v.lostAt, v.warming = time.Now(), time.Time{}, false
	return nil
}

// lost 处理桌面复制的中断：换分辨率、全屏切换之后系统要求重建。超过期限仍不行就报错。
func (v *winVideo) lost(err error, wait time.Duration) (bool, error) {
	drop(&v.duplication)
	if !duplicationPending(resultOf(err)) {
		return false, err
	}
	if v.lostAt.IsZero() {
		v.lostAt = time.Now()
	} else if time.Since(v.lostAt) > duplicationGrace {
		return false, err
	}
	time.Sleep(max(wait, 10*time.Millisecond))
	return false, nil
}

func (v *winVideo) Next(cfg StreamConfig, wait time.Duration) (bool, error) {
	if v.encoder != nil {
		if _, err := v.encoder.ready(); err != nil {
			return false, err
		}
		// 采集和编码共用一个设备。等新画面时可能占着设备的锁，编码器有活时不长等。
		if v.encoder.inFlight() > 0 {
			wait = min(wait, 2*time.Millisecond)
		}
	}
	if cfg.Display != v.display {
		drop(&v.duplication)
		v.display, v.lostAt = cfg.Display, time.Time{}
	}
	if v.duplication == nil {
		if err := v.duplicate(); err != nil {
			return v.lost(err, wait)
		}
	}
	var info dxgiFrameInfo
	var resource *comObject
	hr := v.duplication.call(vtDuplicationAcquire, uintptr(wait.Milliseconds()), uintptr(unsafe.Pointer(&info)), uintptr(unsafe.Pointer(&resource)))
	if winResult(uint32(hr)) == dxgiErrorWaitTimeout {
		if v.warming && time.Since(v.openedAt) >= duplicationWarmup {
			v.warming = false
			return true, nil
		}
		return false, nil
	}
	if err := comError("AcquireNextFrame", hr); err != nil {
		return v.lost(err, 0)
	}
	first := !v.warming && v.captured.Before(v.openedAt)
	var err error
	if info.presented != 0 || first {
		err = v.keep(resource)
	}
	resource.release()
	hr = v.duplication.call(vtDuplicationReleaseFrame)
	if err != nil {
		return false, err
	}
	if err := comError("ReleaseFrame", hr); err != nil {
		return v.lost(err, 0)
	}
	if info.presented != 0 {
		v.warming = false
		return true, nil
	}
	if first {
		v.warming = true
		return false, nil
	}
	if v.warming {
		// 鼠标一直在动时等不到超时，也要按时放行。
		v.warming = time.Since(v.openedAt) < duplicationWarmup
		return !v.warming, nil
	}
	return cfg.ShowsCursor && info.mouseMoved != 0, nil
}

// keep 把刚拿到的画面复制成自己的一份：系统的那份还回去之后就不能再用。
func (v *winVideo) keep(resource *comObject) error {
	texture, err := resource.query(&iidD3D11Texture2D)
	if err != nil {
		return err
	}
	defer texture.release()
	from := textureDesc(texture)
	if from.format != dxgiFormatBGRA8 {
		return fmt.Errorf("the desktop picture has format %d", from.format)
	}
	if v.desktop != nil {
		if have := textureDesc(v.desktop); have.width != from.width || have.height != from.height {
			v.scale.close()
			drop(&v.desktop)
		}
	}
	if v.desktop == nil {
		if v.desktop, err = v.gpu.texture(from.width, from.height, 0); err != nil {
			return err
		}
	}
	v.gpu.context.call(vtContextCopyResource, v.desktop.ptr(), texture.ptr())
	v.captured = time.Now()
	return nil
}

func (v *winVideo) Encode(cfg StreamConfig, key bool) (bool, error) {
	if v.desktop == nil || cfg.Width < 2 || cfg.Height < 2 {
		return false, errors.New("no picture to encode")
	}
	format := &mfVideoFormatH264
	if cfg.HEVC {
		format = &mfVideoFormatHEVC
	}
	if cfg.AV1 {
		format = &mfVideoFormatAV1
	}
	e := v.encoder
	if e != nil && (e.format != format || e.width != cfg.Width || e.height != cfg.Height || e.fps != max(1, cfg.FPS) ||
		e.kbps != cfg.BitrateKbps && !e.setBitrate(cfg.BitrateKbps)) {
		v.closeEncoder()
		e = nil
	}
	if e == nil {
		var err error
		if e, err = newWinEncoder(v.gpu, format, cfg.Width, cfg.Height, cfg.FPS, cfg.BitrateKbps, v.emit); err != nil {
			return false, err
		}
		v.encoder, key = e, true
	}
	if ok, err := e.ready(); !ok {
		return false, err
	}
	sample, texture, slice, err := e.sample()
	if err != nil || sample == nil {
		return false, err
	}
	defer sample.release()
	defer texture.release()
	began := time.Now()
	if err := v.draw(cfg, texture, slice); err != nil {
		return false, err
	}
	v.gpu.context.call(vtContextFlush)
	return true, e.submit(sample, key, Frame{Seq: cfg.Seq, CaptureMs: began.UnixMilli()}, began)
}

// draw 把桌面画进编码器的图。要带光标时先画成正向的 BGRA，用 GDI 叠上光标，再转成 NV12。
func (v *winVideo) draw(cfg StreamConfig, target *comObject, slice uint32) error {
	w, h := cfg.Width, cfg.Height
	if !cfg.ShowsCursor {
		return v.scale.draw(v.desktop, target, slice, v.rotation, w, h)
	}
	if v.composed != nil {
		if have := textureDesc(v.composed); int(have.width) != w || int(have.height) != h {
			v.mix.close()
			drop(&v.composed)
		}
	}
	if v.composed == nil {
		var err error
		if v.composed, err = v.gpu.texture(uint32(w), uint32(h), d3d11MiscGDICompatible); err != nil {
			return err
		}
	}
	if err := v.scale.draw(v.desktop, v.composed, 0, v.rotation, w, h); err != nil {
		return err
	}
	surface, err := v.composed.query(&iidDXGISurface1)
	if err != nil {
		return err
	}
	defer surface.release()
	leave, err := enterDesktop()
	if err != nil {
		return err
	}
	defer leave()
	var dc uintptr
	if err := comError("IDXGISurface1.GetDC", surface.call(vtSurface1GetDC, 0, uintptr(unsafe.Pointer(&dc)))); err != nil {
		return err
	}
	drawSharedCursor(dc, cfg.Display, w, h)
	if err := comError("IDXGISurface1.ReleaseDC", surface.call(vtSurface1ReleaseDC, 0)); err != nil {
		return err
	}
	return v.mix.draw(v.composed, target, slice, 0, w, h)
}

// ProbeH264 用一张空白图真的编一帧，确认这台设备的显卡、驱动和编码器能用。不读屏幕。
func ProbeH264() error { return probeVideo(false, false, H264FPS) }
func ProbeHEVC() error { return probeVideo(true, false, H264FPS) }
func ProbeAV1() error  { return probeVideo(false, true, H264FPS) }

// A 144 Hz media type must produce a keyframe. This checks that the driver
// accepts the mode, not the sustained throughput of a particular desktop.
func ProbeH264HighFPS() error { return probeVideo(false, false, 144) }

func probeVideo(hevc, av1 bool, fps int) error {
	frames := make(chan Frame, encoderInFlight)
	v, err := openWinVideo(func(f Frame) {
		select {
		case frames <- f:
		default:
		}
	})
	if err != nil {
		return err
	}
	defer v.Close()
	adapter, output, luid, err := findOutput(Display{})
	if err != nil {
		return err
	}
	defer adapter.release()
	defer output.release()
	if err := v.openGPU(adapter, luid); err != nil {
		return err
	}
	if v.desktop, err = v.gpu.texture(1920, 1080, 0); err != nil {
		return err
	}
	cfg := StreamConfig{HEVC: hevc, AV1: av1, Seq: 1, Width: 1280, Height: 720, FPS: fps, Codec: CodecH264, BitrateKbps: 4000}
	deadline := time.Now().Add(probeTimeout)
	for sent := false; ; {
		if !sent {
			if sent, err = v.Encode(cfg, true); err != nil {
				return err
			}
		} else if _, err := v.encoder.ready(); err != nil {
			return err
		}
		select {
		case f := <-frames:
			if !f.Key || f.Seq != cfg.Seq || av1 && AV1CodecString(f.Data) == "" || hevc && len(hevcSPS(f.Data)) == 0 {
				return errors.New("the encoder did not start with a keyframe")
			}
			return nil
		case <-time.After(5 * time.Millisecond):
		}
		if time.Now().After(deadline) {
			return errors.New("the encoder did not return a picture in time")
		}
	}
}
