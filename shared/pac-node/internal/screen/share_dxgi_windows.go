//go:build windows && (amd64 || arm64)

package screen

import (
	"errors"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Desktop Duplication is optional. We only use it for a matching, unrotated
// output at native size. GDI still handles scaling, older drivers and sessions
// where a second duplication interface is unavailable.
var (
	dxgiFactory  = windows.NewLazySystemDLL("dxgi.dll").NewProc("CreateDXGIFactory1")
	d3dCreate    = windows.NewLazySystemDLL("d3d11.dll").NewProc("D3D11CreateDevice")
	iidFactory1  = winIID("770aae78-f26f-4dba-a829-253c83d1b387")
	iidOutput1   = winIID("00cddea8-939b-4b83-a340-a685226666cc")
	iidTexture2D = winIID("6f15aaf2-d208-4e89-9ab4-489535d34f9c")
)

const (
	dxEnumAdapters1 = 12 // IDXGIFactory1
	dxEnumOutputs   = 7  // IDXGIAdapter
	dxGetDesc       = 7  // IDXGIOutput
	dxDuplicate     = 22 // IDXGIOutput1
	dxAcquire       = 8  // IDXGIOutputDuplication
	dxMapSurface    = 12
	dxUnmapSurface  = 13
	dxReleaseFrame  = 14
	dxCreateTexture = 5  // ID3D11Device
	dxTextureDesc   = 10 // ID3D11Texture2D
	dxMap           = 14 // ID3D11DeviceContext
	dxUnmap         = 15
	dxCopyResource  = 47

	dxTimeout = winHRESULT(0x887a0027)
	dxLost    = winHRESULT(0x887a0026)
	dxDenied  = winHRESULT(0x80070005)
)

// Layout from dxgi.h, dxgi1_2.h and d3d11.h.
type dxOutput struct {
	name               [32]uint16
	rect               windows.Rect
	attached, rotation uint32
	monitor            uintptr
}
type dxTexture struct {
	width, height, levels, layers, format, samples, quality uint32
	usage, bind, cpu, misc                                  uint32
}
type dxFrame struct {
	present, mouse                    int64
	accumulated, coalesced, protected uint32
	x, y                              int32
	visible, metadata, shape          uint32
}
type dxMapped struct {
	pixels       *byte
	pitch, depth uint32
}

type dxSession struct {
	display                           Display
	device, immediate, dup, staging   *winCOM
	disabled, hardwarePointer, system bool
	last                              time.Time
}

func init() {
	newDesktopCopy = func() desktopCopy { return &dxSession{} }
}

func (s *dxSession) close() {
	s.staging.release()
	s.dup.release()
	s.immediate.release()
	s.device.release()
	*s = dxSession{}
}

func (s *dxSession) open(d Display) error {
	if dxgiFactory.Find() != nil || d3dCreate.Find() != nil {
		return errors.New("desktop duplication unavailable")
	}
	var factory *winCOM
	hr, _, _ := dxgiFactory.Call(uintptr(unsafe.Pointer(&iidFactory1)), uintptr(unsafe.Pointer(&factory)))
	if err := winCheck(hr); err != nil {
		return err
	}
	defer factory.release()
	for i := 0; i < 32; i++ {
		var adapter *winCOM
		if err := factory.call(dxEnumAdapters1, uintptr(i), uintptr(unsafe.Pointer(&adapter))); err != nil {
			return err
		}
		match, err := s.onAdapter(adapter, d)
		adapter.release()
		if match || err != nil {
			return err
		}
	}
	return errors.New("desktop output unavailable")
}

func (s *dxSession) onAdapter(adapter *winCOM, d Display) (bool, error) {
	for j := 0; j < 32; j++ {
		var out *winCOM
		if adapter.call(dxEnumOutputs, uintptr(j), uintptr(unsafe.Pointer(&out))) != nil {
			break
		}
		var desc dxOutput
		if out.call(dxGetDesc, uintptr(unsafe.Pointer(&desc))) != nil || !desc.matches(d) {
			out.release()
			continue
		}
		defer out.release()
		var one *winCOM
		if err := out.call(winQueryInterface, uintptr(unsafe.Pointer(&iidOutput1)), uintptr(unsafe.Pointer(&one))); err != nil {
			return true, err
		}
		defer one.release()
		// An explicit adapter requires D3D_DRIVER_TYPE_UNKNOWN. The desktop
		// surface is BGRA8. This context is used by the single capture loop.
		const bgraSupport = 0x20
		const sdk = 7
		hr, _, _ := d3dCreate.Call(uintptr(unsafe.Pointer(adapter)), 0, 0, bgraSupport, 0, 0, sdk,
			uintptr(unsafe.Pointer(&s.device)), 0, uintptr(unsafe.Pointer(&s.immediate)))
		if err := winCheck(hr); err != nil {
			return true, err
		}
		if err := one.call(dxDuplicate, uintptr(unsafe.Pointer(s.device)), uintptr(unsafe.Pointer(&s.dup))); err != nil {
			return true, err
		}
		var mode struct {
			width, height, rateNum, rateDen, format, scan, scale, rotation, system uint32
		}
		_ = s.dup.call(dxGetDesc, uintptr(unsafe.Pointer(&mode)))
		if mode.format != 87 || mode.rotation != 1 || int(mode.width) != d.PixelWidth || int(mode.height) != d.PixelHeight {
			return true, errors.New("unexpected desktop mode")
		}
		s.system = mode.system != 0
		s.display = d
		return true, nil
	}
	return false, nil
}

func (o dxOutput) matches(d Display) bool {
	return o.attached != 0 && o.rotation == 1 && uint32(o.monitor) == d.ID &&
		float64(o.rect.Left) == d.X && float64(o.rect.Top) == d.Y &&
		int(o.rect.Right-o.rect.Left) == d.PixelWidth && int(o.rect.Bottom-o.rect.Top) == d.PixelHeight
}

// Duplicate only while the standard attended path is actively copying the
// selected display. Loss of access ends the session. Other unsupported modes
// revert to the normal GDI capture without reusing stale image memory.
func (s *dxSession) blit(d Display, dst []byte) (bool, bool, error) {
	if s.disabled {
		return false, false, nil
	}
	if s.display != d {
		s.close()
	}
	var err error
	if s.dup == nil {
		err = s.open(d)
	}
	if err == nil {
		err = s.read(dst)
	}
	if err == nil {
		s.last = time.Now()
		return true, s.hardwarePointer, nil
	}
	if err == dxTimeout {
		// Refresh static content (including a pending keyframe request) from the
		// live desktop, never a previously mapped frame.
		if time.Since(s.last) < 150*time.Millisecond {
			return false, false, errDesktopUnchanged
		}
		s.last = time.Now()
		return false, false, nil
	}
	s.close()
	s.disabled = true
	if err == dxLost || err == dxDenied {
		return false, false, unavailableDesktop()
	}
	return false, false, nil
}

func (s *dxSession) read(dst []byte) (err error) {
	var info dxFrame
	var resource *winCOM
	// Only copy a new image. A short Windows blocking wait can cost an entire
	// refresh interval on software adapters. The caller paces empty polls.
	if err = s.dup.call(dxAcquire, 0, uintptr(unsafe.Pointer(&info)), uintptr(unsafe.Pointer(&resource))); err != nil {
		return err
	}
	defer func() {
		resource.release()
		if releaseErr := s.dup.call(dxReleaseFrame); releaseErr != nil {
			err = releaseErr
		}
	}()
	if info.mouse != 0 {
		s.hardwarePointer = info.visible != 0
	}
	if s.system {
		// No additional texture, GPU readback or cached desktop image when the
		// driver has already mapped the current presentation into system memory.
		var rect struct {
			pitch  int32
			pixels *byte
		}
		if err = s.dup.call(dxMapSurface, uintptr(unsafe.Pointer(&rect))); err != nil {
			return err
		}
		err = s.copyRows(dst, rect.pixels, int(rect.pitch))
		if u := s.dup.call(dxUnmapSurface); u != nil {
			return u
		}
		return err
	}
	if err = s.stage(resource); err != nil {
		return err
	}
	var mapping dxMapped
	texture := uintptr(unsafe.Pointer(s.staging))
	if err = s.immediate.call(dxMap, texture, 0, 1, 0, uintptr(unsafe.Pointer(&mapping))); err != nil {
		return err
	}
	defer s.immediate.call(dxUnmap, texture, 0)
	return s.copyRows(dst, mapping.pixels, int(mapping.pitch))
}

func (s *dxSession) copyRows(dst []byte, pixels *byte, pitch int) error {
	w, h := s.display.PixelWidth*4, s.display.PixelHeight
	if pixels == nil || w <= 0 || h <= 0 || pitch < w || pitch > 256<<20/h || len(dst) != w*h {
		return errors.New("invalid desktop mapping")
	}
	src := unsafe.Slice(pixels, (h-1)*pitch+w)
	if pitch == w {
		copy(dst, src)
	} else {
		for y := 0; y < h; y++ {
			copy(dst[y*w:(y+1)*w], src[y*pitch:][:w])
		}
	}
	return nil
}

func (s *dxSession) stage(resource *winCOM) error {
	if resource == nil {
		return errors.New("missing desktop resource")
	}
	var frame *winCOM
	if err := resource.call(winQueryInterface, uintptr(unsafe.Pointer(&iidTexture2D)), uintptr(unsafe.Pointer(&frame))); err != nil {
		return err
	}
	defer frame.release()
	var desc dxTexture
	_ = frame.call(dxTextureDesc, uintptr(unsafe.Pointer(&desc))) // void
	if int(desc.width) != s.display.PixelWidth || int(desc.height) != s.display.PixelHeight ||
		desc.format != 87 || desc.levels != 1 || desc.layers != 1 || desc.samples != 1 || desc.quality != 0 {
		return errors.New("unsupported desktop texture")
	}
	if s.staging == nil {
		// D3D11_USAGE_STAGING with D3D11_CPU_ACCESS_READ, no bind flags.
		desc.usage, desc.bind, desc.cpu, desc.misc = 3, 0, 0x20000, 0
		if err := s.device.call(dxCreateTexture, uintptr(unsafe.Pointer(&desc)), 0, uintptr(unsafe.Pointer(&s.staging))); err != nil {
			return err
		}
	}
	_ = s.immediate.call(dxCopyResource, uintptr(unsafe.Pointer(s.staging)), uintptr(unsafe.Pointer(frame))) // void
	return nil
}
