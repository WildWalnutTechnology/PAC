//go:build linux

package x11screen

import (
	"errors"
	"fmt"
	"runtime"
	"strconv"
	"sync"
	"time"
	"unsafe"

	"github.com/ebitengine/purego"
)

// libx264 and libswscale are loaded at run time with purego, so pac-node stays a static
// CGO_ENABLED=0 binary and the Agent 电脑 encodes in-process: no ffmpeg pipeline adding a frame of
// latency, keyframes exactly when asked for, bitrate changes without a restart.
//
// Only a few x264 structures are touched by offset; they have been stable across x264 builds for
// years, and openEncoder checks them against what libx264 itself writes before using them.

const (
	x264CSPI420    = 0x0002
	x264TypeAuto   = 0x0000
	x264TypeIDR    = 0x0001
	x264ParamBytes = 4096 // sizeof(x264_param_t) is about 1 KiB; room to spare
	x264PicBytes   = 1024 // sizeof(x264_picture_t) is a few hundred bytes

	// x264_picture_t
	picType     = 0
	picKeyframe = 12
	picPTS      = 16
	picCSP      = 40
	picPlanes   = 44
	picStride   = 48
	picPlane    = 64
	// x264_nal_t
	nalPayload = 24
	// x264_param_t: width and height have no x264_param_parse name.
	paramWidth    = 28
	paramHeight   = 32
	paramCSP      = 36
	paramBitDepth = 40

	swsFastBilinear = 1
	swsPoint        = 0x10
)

type libs struct {
	paramDefaultPreset func(p unsafe.Pointer, preset, tune string) int32
	paramParse         func(p unsafe.Pointer, name, value string) int32
	paramApplyProfile  func(p unsafe.Pointer, profile string) int32
	encoderOpen        func(p unsafe.Pointer) uintptr
	encoderReconfig    func(h uintptr, p unsafe.Pointer) int32
	encoderEncode      func(h uintptr, nals *unsafe.Pointer, nal *int32, in, out unsafe.Pointer) int32
	encoderClose       func(h uintptr)
	pictureAlloc       func(pic unsafe.Pointer, csp, w, h int32) int32
	pictureClean       func(pic unsafe.Pointer)

	swsGetContext  func(sw, sh, sf, dw, dh, df, flags int32, a, b, c uintptr) uintptr
	swsScale       func(ctx uintptr, src *uintptr, srcStride *int32, y, h int32, dst *uintptr, dstStride *int32) int32
	swsFreeContext func(ctx uintptr)
	getPixFmt      func(name string) int32

	bgr0, yuv420p int32
}

var (
	libsOnce sync.Once
	libsErr  error
	loaded   libs
)

func dlopen(names ...string) (uintptr, error) {
	var last error
	for _, name := range names {
		h, err := purego.Dlopen(name, purego.RTLD_NOW|purego.RTLD_GLOBAL)
		if err == nil {
			return h, nil
		}
		last = err
	}
	return 0, last
}

func loadLibs() (*libs, error) {
	libsOnce.Do(func() {
		x264, err := dlopen("libx264.so.164", "libx264.so.165", "libx264.so")
		if err != nil {
			libsErr = fmt.Errorf("libx264 is not installed: %w", err)
			return
		}
		sws, err := dlopen("libswscale.so.7", "libswscale.so.8", "libswscale.so.6", "libswscale.so")
		if err != nil {
			libsErr = fmt.Errorf("libswscale is not installed: %w", err)
			return
		}
		avutil, err := dlopen("libavutil.so.58", "libavutil.so.59", "libavutil.so.57", "libavutil.so")
		if err != nil {
			libsErr = fmt.Errorf("libavutil is not installed: %w", err)
			return
		}
		l := &loaded
		defer func() {
			if r := recover(); r != nil {
				libsErr = fmt.Errorf("video libraries are incompatible: %v", r)
			}
		}()
		purego.RegisterLibFunc(&l.paramDefaultPreset, x264, "x264_param_default_preset")
		purego.RegisterLibFunc(&l.paramParse, x264, "x264_param_parse")
		purego.RegisterLibFunc(&l.paramApplyProfile, x264, "x264_param_apply_profile")
		open := ""
		for _, build := range []int{164, 165, 163, 162, 161, 160, 159, 158, 157, 155} {
			name := "x264_encoder_open_" + strconv.Itoa(build)
			if _, err := purego.Dlsym(x264, name); err == nil {
				open = name
				break
			}
		}
		if open == "" {
			libsErr = errors.New("libx264 has no known encoder entry point")
			return
		}
		purego.RegisterLibFunc(&l.encoderOpen, x264, open)
		purego.RegisterLibFunc(&l.encoderReconfig, x264, "x264_encoder_reconfig")
		purego.RegisterLibFunc(&l.encoderEncode, x264, "x264_encoder_encode")
		purego.RegisterLibFunc(&l.encoderClose, x264, "x264_encoder_close")
		purego.RegisterLibFunc(&l.pictureAlloc, x264, "x264_picture_alloc")
		purego.RegisterLibFunc(&l.pictureClean, x264, "x264_picture_clean")
		purego.RegisterLibFunc(&l.swsGetContext, sws, "sws_getContext")
		purego.RegisterLibFunc(&l.swsScale, sws, "sws_scale")
		purego.RegisterLibFunc(&l.swsFreeContext, sws, "sws_freeContext")
		purego.RegisterLibFunc(&l.getPixFmt, avutil, "av_get_pix_fmt")
		l.bgr0, l.yuv420p = l.getPixFmt("bgr0"), l.getPixFmt("yuv420p")
		if l.bgr0 < 0 || l.yuv420p < 0 {
			libsErr = errors.New("libavutil does not know the bgr0 or yuv420p pixel formats")
		}
	})
	if libsErr != nil {
		return nil, libsErr
	}
	return &loaded, nil
}

// Available reports whether H.264 encoding can be loaded on this machine.
func Available() error {
	_, err := loadLibs()
	return err
}

// encoderConfig is what one encoder session produces.
type encoderConfig struct {
	srcW, srcH int // captured BGRX picture
	dstW, dstH int // encoded size (scaled by swscale in the same pass as the color conversion)
	fps        int
	kbps       int
}

// vbv is the rate cap and buffer for the next picture.
// credit is how many frame intervals of idle time the picture may use, 1 in motion. x264 refills
// its buffer by one frame interval per picture whatever the timestamps say (without lookahead it
// cannot know a duration), so vbv returns a larger buffer and a refill to match, for this picture only.
func (cfg encoderConfig) vbv(first bool, credit int) (maxrate, bufsize int) {
	if first {
		return cfg.kbps, cfg.vbvKbits(true)
	}
	credit = max(credit, 1)
	return cfg.kbps * credit, max(cfg.vbvKbits(false), cfg.kbps*credit/max(cfg.fps, 1))
}

// At 1440p60 the entire capture and encode must fit in 16.7 ms. Use more
// slices only on large, high-rate streams with two cores to spare for X11
// and the application. Keep the existing split on smaller ACO instances.
func (cfg encoderConfig) sliceThreads(parallelism int) int {
	if parallelism >= 8 && cfg.fps >= 60 && cfg.dstW*cfg.dstH >= 2560*1440 {
		return 6
	}
	return 4
}

// Give the opening IDR enough room for text before the first paint-over.
// Keep the two-frame buffer for motion and for the narrow-band ladder.
func (cfg encoderConfig) vbvKbits(first bool) int {
	steady := max(cfg.kbps*2/max(cfg.fps, 1), 1)
	if !first || cfg.kbps <= 1500 {
		return steady
	}
	// Up to two bits per output pixel, 1/6 second at the rate cap and
	// 1,500 kbit (~188 kB) even on a high-rate 4K stream.
	return max(steady, min(cfg.dstW*cfg.dstH*2/1000, cfg.kbps/6, 1500))
}

// encoder is one x264 session plus the BGRX → I420 scaler feeding it. Not safe for concurrent use.
type band struct {
	ctx  uintptr
	y, h int
}

const conversionBands = 4

type encoder struct {
	l     *libs
	cfg   encoderConfig
	rate  int // vbv-maxrate and vbv-bufsize x264 has now
	vbv   int
	param []byte
	pic   []byte
	out   []byte
	h     uintptr
	sws   uintptr
	// bands: without scaling the color conversion runs as horizontal bands in parallel (swscale
	// converts on one thread; a 1080p picture takes about 4 ms that way).
	bands []band
	pts   int64
	plane [4]uintptr
	strid [4]int32
}

func i(v int) string { return strconv.Itoa(v) }

func openEncoder(cfg encoderConfig) (*encoder, error) {
	l, err := loadLibs()
	if err != nil {
		return nil, err
	}
	if cfg.dstW%2 != 0 || cfg.dstH%2 != 0 || cfg.dstW < 16 || cfg.dstH < 16 {
		return nil, fmt.Errorf("encoded size %dx%d must be even and at least 16", cfg.dstW, cfg.dstH)
	}
	e := &encoder{l: l, cfg: cfg, param: make([]byte, x264ParamBytes), pic: make([]byte, x264PicBytes), out: make([]byte, x264PicBytes)}
	p := unsafe.Pointer(&e.param[0])
	// superfast keeps CABAC and the deblocking filter (sharper text per bit than ultrafast) at about
	// the same speed on screen content; zerolatency means no B-frames, no lookahead, sliced threads.
	if l.paramDefaultPreset(p, "superfast", "zerolatency") != 0 {
		return nil, errors.New("x264 rejected its preset")
	}
	// The layout check for the two fields set by offset: the preset leaves an 8-bit I420 encoder
	// with no size yet.
	if *(*int32)(unsafe.Add(p, paramCSP)) != x264CSPI420 || *(*int32)(unsafe.Add(p, paramBitDepth)) != 8 ||
		*(*int32)(unsafe.Add(p, paramWidth)) != 0 || *(*int32)(unsafe.Add(p, paramHeight)) != 0 {
		return nil, errors.New("this libx264 has an unexpected parameter layout")
	}
	*(*int32)(unsafe.Add(p, paramWidth)) = int32(cfg.dstW)
	*(*int32)(unsafe.Add(p, paramHeight)) = int32(cfg.dstH)
	e.rate, e.vbv = cfg.vbv(true, 1)
	for _, kv := range [][2]string{
		{"fps", i(cfg.fps)},
		{"threads", i(cfg.sliceThreads(runtime.GOMAXPROCS(0)))}, {"sliced-threads", "1"},
		{"keyint", "infinite"}, {"scenecut", "0"},
		// The most aggressive emergency quantization can hide a changed block
		// until the next paint-over. Preserve the first response to input.
		{"qpmax", "65"},
		{"crf", "23"}, {"vbv-maxrate", i(e.rate)}, {"vbv-bufsize", i(e.vbv)},
		{"annexb", "1"}, {"repeat-headers", "1"}, {"aud", "0"},
		{"colorprim", "smpte170m"}, {"transfer", "smpte170m"}, {"colormatrix", "smpte170m"}, {"range", "tv"},
		{"log", "-1"},
	} {
		r := l.paramParse(p, kv[0], kv[1])
		if r != 0 && kv[0] == "range" {
			r = l.paramParse(p, "fullrange", "off") // builds before the range option
		}
		if r != 0 {
			return nil, fmt.Errorf("x264 parameter %s=%s rejected (%d)", kv[0], kv[1], r)
		}
	}
	if l.paramApplyProfile(p, "high") != 0 {
		return nil, errors.New("x264 rejected the high profile")
	}
	pic := unsafe.Pointer(&e.pic[0])
	if l.pictureAlloc(pic, x264CSPI420, int32(cfg.dstW), int32(cfg.dstH)) != 0 {
		return nil, errors.New("x264 could not allocate a picture")
	}
	// The layout check: these are what x264_picture_alloc wrote for an I420 picture.
	if *(*int32)(unsafe.Add(pic, picCSP)) != x264CSPI420 || *(*int32)(unsafe.Add(pic, picPlanes)) != 3 ||
		*(*int32)(unsafe.Add(pic, picStride)) < int32(cfg.dstW) {
		l.pictureClean(pic)
		return nil, errors.New("this libx264 has an unexpected picture layout")
	}
	for k := 0; k < 3; k++ {
		e.strid[k] = *(*int32)(unsafe.Add(pic, picStride+4*k))
		e.plane[k] = *(*uintptr)(unsafe.Add(pic, picPlane+8*k))
	}
	e.h = l.encoderOpen(p)
	if e.h == 0 {
		l.pictureClean(pic)
		return nil, errors.New("x264 could not open an encoder")
	}
	if cfg.srcW == cfg.dstW && cfg.srcH == cfg.dstH {
		// No scaling: only the color conversion, in even-height bands.
		step := (cfg.dstH/conversionBands + 1) &^ 1
		for y := 0; y < cfg.dstH; y += step {
			h := min(step, cfg.dstH-y)
			ctx := l.swsGetContext(int32(cfg.srcW), int32(h), l.bgr0, int32(cfg.dstW), int32(h), l.yuv420p, swsPoint, 0, 0, 0)
			if ctx == 0 {
				e.close()
				return nil, errors.New("swscale could not convert the screen picture")
			}
			e.bands = append(e.bands, band{ctx, y, h})
		}
		return e, nil
	}
	e.sws = l.swsGetContext(int32(cfg.srcW), int32(cfg.srcH), l.bgr0, int32(cfg.dstW), int32(cfg.dstH), l.yuv420p, swsFastBilinear, 0, 0, 0)
	if e.sws == 0 {
		e.close()
		return nil, errors.New("swscale could not convert the screen picture")
	}
	return e, nil
}

// setBitrate changes the rate cap in place; the stream continues without a keyframe.
func (e *encoder) setBitrate(kbps, credit int) error {
	cfg := e.cfg
	cfg.kbps = kbps
	rate, vbv := cfg.vbv(e.pts == 0, credit)
	if rate == e.rate && vbv == e.vbv {
		e.cfg = cfg
		return nil
	}
	p := unsafe.Pointer(&e.param[0])
	if e.l.paramParse(p, "vbv-maxrate", i(rate)) != 0 || e.l.paramParse(p, "vbv-bufsize", i(vbv)) != 0 {
		return errors.New("x264 rejected the new bitrate")
	}
	if e.l.encoderReconfig(e.h, p) != 0 {
		return errors.New("x264 could not change the bitrate")
	}
	e.cfg, e.rate, e.vbv = cfg, rate, vbv
	return nil
}

// encode converts one BGRX picture (stride bytes per row, at src) and encodes it. The result is
// an Annex B access unit (SPS and PPS in front of keyframes); it is valid until the next call.
// idle is the time whose bits the picture may use: since the last one, up to the session's credit.
func (e *encoder) encode(src uintptr, stride int, forceKey bool, idle time.Duration) (data []byte, key bool, err error) {
	// The opening buffer and the credit last for one picture.
	if err := e.setBitrate(e.cfg.kbps, int(idle/(time.Second/time.Duration(e.cfg.fps)))); err != nil {
		return nil, false, err
	}
	e.convert(src, stride)
	pic := unsafe.Pointer(&e.pic[0])
	typ := int32(x264TypeAuto)
	if forceKey {
		typ = x264TypeIDR
	}
	*(*int32)(unsafe.Add(pic, picType)) = typ
	*(*int64)(unsafe.Add(pic, picPTS)) = e.pts
	e.pts++
	var nals unsafe.Pointer // C memory owned by x264
	var count int32
	out := unsafe.Pointer(&e.out[0])
	size := e.l.encoderEncode(e.h, &nals, &count, pic, out)
	if size < 0 {
		return nil, false, errors.New("x264 failed to encode a frame")
	}
	if size == 0 || count == 0 || nals == nil {
		return nil, false, nil
	}
	// With annexb, all NAL units of the frame are contiguous from the first payload.
	payload := *(*unsafe.Pointer)(unsafe.Add(nals, nalPayload))
	data = unsafe.Slice((*byte)(payload), int(size))
	return data, *(*int32)(unsafe.Add(out, picKeyframe)) != 0, nil
}

// convert writes the BGRX picture into the x264 picture's I420 planes.
func (e *encoder) convert(src uintptr, stride int) {
	srcStrides := [4]int32{int32(stride)}
	if len(e.bands) == 0 {
		srcPlanes := [4]uintptr{src}
		e.l.swsScale(e.sws, &srcPlanes[0], &srcStrides[0], 0, int32(e.cfg.srcH), &e.plane[0], &e.strid[0])
		return
	}
	var wg sync.WaitGroup
	for _, b := range e.bands {
		wg.Add(1)
		go func() {
			defer wg.Done()
			srcPlanes := [4]uintptr{src + uintptr(b.y*stride)}
			dst := [4]uintptr{
				e.plane[0] + uintptr(b.y*int(e.strid[0])),
				e.plane[1] + uintptr(b.y/2*int(e.strid[1])),
				e.plane[2] + uintptr(b.y/2*int(e.strid[2])),
			}
			strides := srcStrides
			e.l.swsScale(b.ctx, &srcPlanes[0], &strides[0], 0, int32(b.h), &dst[0], &e.strid[0])
		}()
	}
	wg.Wait()
}

func (e *encoder) close() {
	if e.h != 0 {
		e.l.encoderClose(e.h)
		e.h = 0
	}
	if e.sws != 0 {
		e.l.swsFreeContext(e.sws)
		e.sws = 0
	}
	for _, b := range e.bands {
		e.l.swsFreeContext(b.ctx)
	}
	e.bands = nil
	if e.plane[0] != 0 {
		e.l.pictureClean(unsafe.Pointer(&e.pic[0]))
		e.plane = [4]uintptr{}
	}
}
