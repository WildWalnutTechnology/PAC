//go:build windows && (amd64 || arm64)

package screen

// Synchronous Media Foundation AVC encoder. Keep the Windows node cgo-free.
// These are the 64-bit interfaces in mftransform.h, mfobjects.h and icodecapi.h.
// Only the inbox Microsoft encoder is activated. No hardware claim, codec
// downloads, Media Foundation startup or desktop capture on the default path.

import (
	"bytes"
	"errors"
	"fmt"
	"image"
	"runtime"
	"sync"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	mfCreateSample       = mfplat.NewProc("MFCreateSample")
	mfCreateMemoryBuffer = mfplat.NewProc("MFCreateMemoryBuffer")
	coCreate             = windows.NewLazySystemDLL("ole32.dll").NewProc("CoCreateInstance")
)

var (
	microsoftAVC        = winIID("6ca50344-051a-4ded-9779-a43305165e35")
	iidTransform        = winIID("bf94c121-5b05-4e6f-8000-ba598961414d")
	iidSoftwareCodecAPI = winIID("901db4c7-31ce-41a2-85dc-8fa0bf41b8da")
	mfVideo             = winIID("73646976-0000-0010-8000-00aa00389b71")
	mfH264              = winIID("34363248-0000-0010-8000-00aa00389b71")
	mfNV12              = winIID("3231564e-0000-0010-8000-00aa00389b71")
	mfMajor             = winIID("48eba18e-f8c9-4687-bf11-0a74c9f96a8f")
	mfSubtype           = winIID("f7e34c9a-42e8-4714-b74b-cb29d72c35e5")
	mfFrameSize         = winIID("1652c33d-d6b2-4012-b834-72030849a37d")
	mfFrameRate         = winIID("c459a2e8-3d2c-4e44-b132-fee5156c7bb0")
	mfInterlace         = winIID("e2724bb8-e676-4806-b4b2-a8d6efb44ccd")
	mfAverageRate       = winIID("20332624-fb0d-4d9e-bd0d-cbf6786c102e")
	mfProfile           = winIID("ad76a80b-2d5c-4e0b-b375-64e520137036")
	mfLowLatency        = winIID("9c27891a-ed7a-40e1-88e8-b22727a024ee")
	mfSpeed             = winIID("98332df8-03cd-476b-89fa-3f9e442dec9f")
	mfBFrames           = winIID("8d390aac-dc5c-4200-b57f-814d04babab2")
	mfRateControl       = winIID("1c0608e9-370c-4710-8a58-cb6181c42423")
	mfGOPSize           = winIID("95f31b26-95a4-41aa-9303-246a7fc6eef1")
)

// Slots are part of the published COM ABI, including the IUnknown prefix.
const (
	// IMFAttributes, also inherited by IMFMediaType and IMFSample.
	mfSetUint32 = 21
	mfSetUint64 = 22
	mfSetGUID   = 24
	// IMFTransform.
	mfGetOutputStreamInfo = 7
	mfSetInputType        = 15
	mfSetOutputType       = 16
	mfProcessMessage      = 23
	mfProcessInput        = 24
	mfProcessOutput       = 25
	// ICodecAPI.
	mfSetValue = 9
	// IMFSample.
	mfSetSampleTime     = 36
	mfSetSampleDuration = 38
	mfAddBuffer         = 42
	// IMFMediaBuffer.
	mfLock      = 3
	mfUnlock    = 4
	mfSetLength = 6
)

type mfEncoder struct {
	transform       *winCOM
	size            int
	w, h, fps, kbps int
	seq, keyframe   uint64
	index           int64
	com, started    bool
}

func (e *mfEncoder) Close() {
	if e.transform != nil {
		_ = e.transform.call(mfProcessMessage, 0, 0) // MFT_MESSAGE_COMMAND_FLUSH
		e.transform.release()
	}
	if e.started {
		mfShutdown.Call()
	}
	if e.com {
		windows.CoUninitialize()
		runtime.UnlockOSThread()
	}
	*e = mfEncoder{}
}

func (e *mfEncoder) setType(output bool) error {
	var mt *winCOM
	hr, _, _ := mfCreateMediaType.Call(uintptr(unsafe.Pointer(&mt)))
	if err := winCheck(hr); err != nil {
		return err
	}
	defer mt.release()
	subtype, slot := &mfNV12, mfSetInputType
	if output {
		subtype, slot = &mfH264, mfSetOutputType
	}
	for _, a := range []struct{ key, value *windows.GUID }{{&mfMajor, &mfVideo}, {&mfSubtype, subtype}} {
		if err := mt.call(mfSetGUID, uintptr(unsafe.Pointer(a.key)), uintptr(unsafe.Pointer(a.value))); err != nil {
			return err
		}
	}
	if err := mt.call(mfSetUint64, uintptr(unsafe.Pointer(&mfFrameSize)), uintptr(e.w)<<32|uintptr(e.h)); err != nil {
		return err
	}
	if err := mt.call(mfSetUint64, uintptr(unsafe.Pointer(&mfFrameRate)), uintptr(e.fps)<<32|1); err != nil {
		return err
	}
	if err := mt.call(mfSetUint32, uintptr(unsafe.Pointer(&mfInterlace)), 2); err != nil {
		return err
	} // progressive
	if output {
		if err := mt.call(mfSetUint32, uintptr(unsafe.Pointer(&mfAverageRate)), uintptr(e.kbps*1000)); err != nil {
			return err
		}
		if err := mt.call(mfSetUint32, uintptr(unsafe.Pointer(&mfProfile)), 77); err != nil {
			return err
		} // Main
	}
	return e.transform.call(slot, 0, uintptr(unsafe.Pointer(mt)), 0)
}

func (e *mfEncoder) configure() error {
	var api *winCOM
	if err := e.transform.call(winQueryInterface, uintptr(unsafe.Pointer(&iidSoftwareCodecAPI)), uintptr(unsafe.Pointer(&api))); err != nil {
		return err
	}
	defer api.release()
	const vtBool = 11
	const vtUI4 = 19
	for _, a := range []struct {
		key       *windows.GUID
		vt, value uint32
	}{
		{&mfLowLatency, vtBool, 0xffff}, {&mfBFrames, vtUI4, 0}, {&mfRateControl, vtUI4, 0}, {&mfSpeed, vtUI4, 0},
	} {
		// VARIANT is 24 bytes on 64-bit Windows. Only scalar values are used.
		v := [3]uint64{uint64(a.vt), uint64(a.value)}
		if err := api.call(mfSetValue, uintptr(unsafe.Pointer(a.key)), uintptr(unsafe.Pointer(&v))); err != nil {
			return fmt.Errorf("ICodecAPI %v: %w", a.key, err)
		}
	}
	// Avoid frequent large periodic IDRs on a reliable, ordered SSH stream.
	// A decoder request, format change or dropped AU still starts a fresh
	// transform immediately. Older implementations can keep their default.
	gop := [3]uint64{vtUI4, uint64(5 * e.fps)}
	_ = api.call(mfSetValue, uintptr(unsafe.Pointer(&mfGOPSize)), uintptr(unsafe.Pointer(&gop)))
	return nil
}

// open and Close are paired on the same polledShare goroutine, including
// failure paths. The synthetic capability probe uses a separate encoder.
func (e *mfEncoder) open(w, h int, c StreamConfig) (err error) {
	if w < 16 || h < 16 || w > 3840 || h > 3840 || w%2 != 0 || h%2 != 0 || c.FPS < 1 || c.FPS > 60 || c.BitrateKbps < 1 || c.BitrateKbps > 24000 {
		return errors.New("unsupported Windows AVC format")
	}
	for _, p := range []*windows.LazyProc{mfStartup, mfShutdown, mfCreateMediaType, mfCreateSample, mfCreateMemoryBuffer, coCreate} {
		if p.Find() != nil {
			return errors.New("Windows Media Foundation unavailable")
		}
	}
	runtime.LockOSThread()
	if err = windows.CoInitializeEx(0, 0); err != nil && err != syscall.Errno(1) {
		runtime.UnlockOSThread()
		return err
	}
	e.com = true
	defer func() {
		if err != nil {
			e.Close()
		}
	}()
	hr, _, _ := mfStartup.Call(0x20070, 1) // MF_VERSION, MFSTARTUP_LITE
	if err = winCheck(hr); err != nil {
		return err
	}
	e.started = true
	e.w, e.h, e.fps, e.kbps, e.seq, e.keyframe = w, h, c.FPS, c.BitrateKbps, c.Seq, c.Keyframe
	hr, _, _ = coCreate.Call(uintptr(unsafe.Pointer(&microsoftAVC)), 0, 1, uintptr(unsafe.Pointer(&iidTransform)), uintptr(unsafe.Pointer(&e.transform)))
	if err = winCheck(hr); err != nil {
		return fmt.Errorf("Microsoft H.264: %w", err)
	}
	if err = e.configure(); err != nil {
		return err
	}
	if err = e.setType(true); err != nil {
		return fmt.Errorf("AVC output: %w", err)
	}
	if err = e.setType(false); err != nil {
		return fmt.Errorf("NV12 input: %w", err)
	}
	var info struct{ flags, size, alignment uint32 }
	if err = e.transform.call(mfGetOutputStreamInfo, 0, uintptr(unsafe.Pointer(&info))); err != nil {
		return err
	}
	if info.flags&0x100 != 0 || info.size == 0 || info.size > 64<<20 {
		return errors.New("unsupported H.264 output buffer")
	}
	e.size = int(info.size)
	for _, msg := range []uintptr{0x10000000, 0x10000003} { // begin streaming, start of stream
		if err = e.transform.call(mfProcessMessage, msg, 0); err != nil {
			return err
		}
	}
	return nil
}

// The synchronous transform consumes one input sample and returns one access
// unit. We supply its output buffer and reject delayed/multi-sample encoders.
type mfSample struct{ sample, buffer *winCOM }

func (s *mfSample) close() { s.sample.release(); s.buffer.release() }
func (s *mfSample) init(size int) error {
	hr, _, _ := mfCreateSample.Call(uintptr(unsafe.Pointer(&s.sample)))
	if err := winCheck(hr); err != nil {
		return err
	}
	hr, _, _ = mfCreateMemoryBuffer.Call(uintptr(size), uintptr(unsafe.Pointer(&s.buffer)))
	if err := winCheck(hr); err != nil {
		return err
	}
	return s.sample.call(mfAddBuffer, uintptr(unsafe.Pointer(s.buffer)))
}
func (s *mfSample) access(inputSize int, fn func([]byte)) error {
	var data *byte
	var capacity, length uint32
	if err := s.buffer.call(mfLock, uintptr(unsafe.Pointer(&data)), uintptr(unsafe.Pointer(&capacity)), uintptr(unsafe.Pointer(&length))); err != nil {
		return err
	}
	defer s.buffer.call(mfUnlock)
	if inputSize > 0 {
		length = uint32(inputSize)
	}
	if data == nil || length == 0 || length > capacity || length > 64<<20 {
		return errors.New("invalid MF sample size")
	}
	fn(unsafe.Slice(data, int(length)))
	return nil
}

func (e *mfEncoder) frame(src *image.RGBA) ([]byte, error) {
	var in, out mfSample
	defer in.close()
	defer out.close()
	size := e.w * e.h * 3 / 2
	if err := in.init(size); err != nil {
		return nil, err
	}
	if err := in.access(size, func(nv12 []byte) { rgbaToNV12(src, nv12) }); err != nil {
		return nil, err
	}
	if err := in.buffer.call(mfSetLength, uintptr(size)); err != nil {
		return nil, err
	}
	const second = 10000000 // 100 ns sample timestamp units
	if err := in.sample.call(mfSetSampleTime, uintptr(e.index*second/int64(e.fps))); err != nil {
		return nil, err
	}
	if err := in.sample.call(mfSetSampleDuration, uintptr(second/e.fps)); err != nil {
		return nil, err
	}
	if err := out.init(e.size); err != nil {
		return nil, err
	}
	if err := e.transform.call(mfProcessInput, 0, uintptr(unsafe.Pointer(in.sample)), 0); err != nil {
		return nil, fmt.Errorf("AVC input: %w", err)
	}
	var status uint32
	result := struct {
		stream uint32
		sample *winCOM
		flags  uint32
		events *winCOM
	}{sample: out.sample}
	err := e.transform.call(mfProcessOutput, 0, 1, uintptr(unsafe.Pointer(&result)), uintptr(unsafe.Pointer(&status)))
	result.events.release()
	if err != nil {
		return nil, fmt.Errorf("AVC output: %w", err)
	}
	if result.sample != out.sample || result.flags != 0 {
		return nil, errors.New("unexpected AVC transform output")
	}
	var data []byte
	err = out.access(0, func(b []byte) { data = bytes.Clone(b) })
	return data, err
}

func avcUnits(data []byte) (valid, idr bool) {
	// A recovery frame must carry its own SPS/PPS and an IDR slice.
	sps, pps := false, false
	for len(data) > 3 {
		i := bytes.Index(data, []byte{0, 0, 1})
		if i < 0 || i+4 >= len(data) {
			break
		}
		data = data[i+3:]
		switch data[0] & 31 {
		case 7:
			sps = true
		case 8:
			pps = true
		case 5:
			return sps && pps, true
		case 1:
			return true, false
		}
	}
	return false, false
}

func (e *mfEncoder) Encode(img *image.RGBA, cfg StreamConfig) ([]byte, bool, error) {
	w, h := img.Rect.Dx(), img.Rect.Dy()
	// A new transform starts with a self-contained IDR. Never reuse reference
	// frames after a dropped unit, display change, or a keyframe request.
	if e.transform == nil || e.w != w || e.h != h || e.fps != cfg.FPS || e.kbps != cfg.BitrateKbps || e.seq != cfg.Seq || e.keyframe != cfg.Keyframe {
		e.Close()
		if err := e.open(w, h, cfg); err != nil {
			return nil, false, err
		}
	}
	data, err := e.frame(img)
	if err != nil {
		e.Close()
		return nil, false, err
	}
	if cfg.MaxBytes > 0 && len(data) > cfg.MaxBytes {
		e.Close()
		return nil, false, nil // drop and start the next frame with a fresh IDR
	}
	valid, idr := avcUnits(data)
	if !valid || (e.index == 0 && !idr) {
		e.Close()
		return nil, false, errors.New("Windows H.264 did not produce a complete access unit")
	}
	e.index++
	return data, idr, nil
}

func init() {
	// A successful DLL load alone says nothing about sync operation or header
	// format. Exercise the same path as a real stream before advertising AVC.
	windowsAVCAvailable = sync.OnceValue(func() bool {
		e := &mfEncoder{}
		defer e.Close()
		c := StreamConfig{Codec: CodecH264, Width: 640, Height: 360, FPS: 60, BitrateKbps: 2000, MaxBytes: 2 << 20}
		img := image.NewRGBA(image.Rect(0, 0, c.Width, c.Height))
		_, key, err := e.Encode(img, c)
		if err != nil || !key {
			return false
		}
		RegisterFrameEncoder(CodecH264, func() FrameEncoder { return &mfEncoder{} })
		return true
	})
}
