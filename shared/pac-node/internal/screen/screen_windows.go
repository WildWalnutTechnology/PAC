package screen

import (
	"errors"
	"image"
	"runtime"
	"slices"
	"sync/atomic"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	user32   = windows.NewLazySystemDLL("user32.dll")
	kernel32 = windows.NewLazySystemDLL("kernel32.dll")
	gdi32    = windows.NewLazySystemDLL("gdi32.dll")

	getThreadDesktop         = user32.NewProc("GetThreadDesktop")
	getUserObjectInformation = user32.NewProc("GetUserObjectInformationW")
	querySession             = windows.NewLazySystemDLL("wtsapi32.dll").NewProc("WTSQuerySessionInformationW")
	threadDPI                = user32.NewProc("SetThreadDpiAwarenessContext")
	enumDisplayMonitors      = user32.NewProc("EnumDisplayMonitors")
	getMonitorInfo           = user32.NewProc("GetMonitorInfoW")
	getSystemMetrics         = user32.NewProc("GetSystemMetrics")
	getDC                    = user32.NewProc("GetDC")
	releaseDC                = user32.NewProc("ReleaseDC")
	createCompatibleDC       = gdi32.NewProc("CreateCompatibleDC")
	deleteDC                 = gdi32.NewProc("DeleteDC")
	createDIBSection         = gdi32.NewProc("CreateDIBSection")
	selectObject             = gdi32.NewProc("SelectObject")
	deleteObject             = gdi32.NewProc("DeleteObject")
	bitBlt                   = gdi32.NewProc("BitBlt")
	stretchBlt               = gdi32.NewProc("StretchBlt")
	setStretchMode           = gdi32.NewProc("SetStretchBltMode")
	setBrushOrigin           = gdi32.NewProc("SetBrushOrgEx")
	gdiFlush                 = gdi32.NewProc("GdiFlush")
	sendInput                = user32.NewProc("SendInput")
	getLastInputInfo         = user32.NewProc("GetLastInputInfo")
	getTickCount             = kernel32.NewProc("GetTickCount")
)

func Supported() bool { return true }

func unsupported() *Error {
	return Errorf(CodeUnsupported, "live screen sharing is unavailable on this Windows device")
}

// 光标只在共享会话里读，由 WindowsShare 核对授权，见 cursor_windows.go。
func SystemCursor() (CursorSource, error) { return nil, nil }

// 只操作当前登录用户正在使用的桌面。锁屏、UAC 安全桌面、断开的远程会话都不切换桌面。
func desktopActive() bool {
	const (
		uoiIO             = 6
		wtsSessionInfoEx  = 25
		wtsCurrentSession = ^uint32(0)
	)
	desk, _, _ := getThreadDesktop.Call(uintptr(windows.GetCurrentThreadId()))
	var active int32
	ok, _, _ := getUserObjectInformation.Call(desk, uoiIO, uintptr(unsafe.Pointer(&active)), unsafe.Sizeof(active), 0)
	if desk == 0 || ok == 0 || active == 0 {
		return false
	}
	var state *win32Session
	var size uint32
	ok, _, _ = querySession.Call(0, uintptr(wtsCurrentSession), wtsSessionInfoEx, uintptr(unsafe.Pointer(&state)), uintptr(unsafe.Pointer(&size)))
	if ok == 0 || state == nil {
		return false
	}
	defer windows.WTSFreeMemory(uintptr(unsafe.Pointer(state)))
	return state.unlocked(size)
}

func Check() Permissions {
	ready := desktopActive() && threadDPI.Find() == nil
	_, err := SinceUserInput()
	return Permissions{ScreenRecording: ready, Accessibility: ready && err == nil}
}

func unavailableDesktop() error {
	return Errorf(CodeDesktopUnavailable, "Windows requires an active, unlocked desktop on this device")
}

// 枚举、截图、输入必须使用同一个物理像素空间，包括跨屏缩放比例不同的情况。
func enterDesktop() (func(), error) {
	runtime.LockOSThread()
	if !desktopActive() || threadDPI.Find() != nil {
		runtime.UnlockOSThread()
		return nil, unavailableDesktop()
	}
	prev, _, _ := threadDPI.Call(^uintptr(2)) // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE
	if prev == 0 {
		runtime.UnlockOSThread()
		return nil, unavailableDesktop()
	}
	return func() {
		threadDPI.Call(prev)
		runtime.UnlockOSThread()
	}, nil
}

var monitorCallback = windows.NewCallback(func(monitor, _ uintptr, rect *windows.Rect, out *[]Display) uintptr {
	w, h := rect.Right-rect.Left, rect.Bottom-rect.Top
	if w > 0 && h > 0 {
		*out = append(*out, Display{
			ID: uint32(monitor), Main: rect.Left == 0 && rect.Top == 0,
			X: float64(rect.Left), Y: float64(rect.Top), Width: float64(w), Height: float64(h),
			PixelWidth: int(w), PixelHeight: int(h), Scale: 1,
		})
	}
	return 1
})

func Displays() ([]Display, error) {
	leave, err := enterDesktop()
	if err != nil {
		return nil, err
	}
	defer leave()
	var ds []Display
	ok, _, _ := enumDisplayMonitors.Call(0, 0, monitorCallback, uintptr(unsafe.Pointer(&ds)))
	if ok == 0 || len(ds) == 0 {
		return nil, unavailableDesktop()
	}
	// Windows 的主屏原点为 (0,0)，其余按位置稳定排序。
	slices.SortFunc(ds, func(a, b Display) int {
		if a.Main != b.Main {
			if a.Main {
				return -1
			}
			return 1
		}
		if a.X != b.X {
			return int(a.X - b.X)
		}
		return int(a.Y - b.Y)
	})
	for i := range ds {
		ds[i].Index = i + 1
	}
	return ds, nil
}

func checkMonitor(d Display) error {
	var info struct {
		size          uint32
		monitor, work windows.Rect
		flags         uint32
	}
	info.size = uint32(unsafe.Sizeof(info))
	ok, _, _ := getMonitorInfo.Call(uintptr(int32(d.ID)), uintptr(unsafe.Pointer(&info)))
	r := info.monitor
	if ok == 0 || float64(r.Left) != d.X || float64(r.Top) != d.Y ||
		int(r.Right-r.Left) != d.PixelWidth || int(r.Bottom-r.Top) != d.PixelHeight {
		return Errorf(CodeSnapshotRequired, "Windows display %d changed; take a fresh screenshot", d.Index)
	}
	return nil
}

func CheckAgentInputDisplay(d Display, _ bool) error {
	return CheckAgentDisplay(d)
}

func CheckAgentDisplay(d Display) error {
	leave, err := enterDesktop()
	if err != nil {
		return err
	}
	defer leave()
	return checkMonitor(d)
}

func Capture(d Display) (image.Image, error) {
	return captureWindows(d, d.PixelWidth, d.PixelHeight)
}

var errScaleUnsupported = errors.New("GDI scaling unavailable")

// 直接生成目标分辨率的整屏截图，省去高分屏原图的内存分配和逐像素缩放。
// 仅在设备驱动不支持缩放时回到通用的 Capture + Resize。
func CaptureJPEG(d Display, s Space) ([]byte, error) {
	img, err := captureWindows(d, s.ImageWidth, s.ImageHeight)
	if err == errScaleUnsupported {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if Blank(img) {
		return nil, Errorf(CodeBlank, "the Windows desktop is blank; check that the display is on and unlocked")
	}
	return Encode(img, "jpeg")
}

// BITMAPINFOHEADER
type winBitmapHeader struct {
	size          uint32
	width, height int32
	planes, bpp   uint16
	_             [6]uint32
}

// GDI 直接写入内存中从上往下的 BGRA 位图，无需文件或额外的图片编解码。
func captureWindows(d Display, w, h int) (*image.RGBA, error) {
	return captureWindowsFrame(d, w, h, false)
}

func captureWindowsFrame(d Display, w, h int, showCursor bool) (*image.RGBA, error) {
	return captureWindowsUsing(d, w, h, showCursor, nil, nil)
}

func captureWindowsUsing(d Display, w, h int, showCursor bool, device desktopCopy, frames *atomic.Uint64) (*image.RGBA, error) {
	leave, err := enterDesktop()
	if err != nil {
		return nil, err
	}
	defer leave()
	if err := checkMonitor(d); err != nil {
		return nil, err
	}
	const maxPixels = 64 << 20
	if w <= 0 || h <= 0 || w > maxPixels/h {
		return nil, Errorf(CodeCapture, "invalid Windows display dimensions")
	}
	src, _, _ := getDC.Call(0)
	if src == 0 {
		return nil, Errorf(CodeCapture, "cannot open the Windows screen")
	}
	defer releaseDC.Call(0, src)
	dest, _, _ := createCompatibleDC.Call(src)
	if dest == 0 {
		return nil, Errorf(CodeCapture, "cannot create a Windows capture surface")
	}
	defer deleteDC.Call(dest)
	header := winBitmapHeader{size: 40, width: int32(w), height: -int32(h), planes: 1, bpp: 32}
	var pixels *byte
	bitmap, _, _ := createDIBSection.Call(src, uintptr(unsafe.Pointer(&header)), 0, uintptr(unsafe.Pointer(&pixels)), 0, 0)
	if bitmap == 0 {
		return nil, Errorf(CodeCapture, "cannot allocate a Windows bitmap")
	}
	defer deleteObject.Call(bitmap)
	old, _, _ := selectObject.Call(dest, bitmap)
	if old == 0 || pixels == nil {
		return nil, Errorf(CodeCapture, "cannot select a Windows bitmap")
	}
	defer selectObject.Call(dest, old)
	const copyLayers = 0x00cc0020 | 0x40000000 // SRCCOPY | CAPTUREBLT
	x, y := uintptr(int(d.X)), uintptr(int(d.Y))
	if w == d.PixelWidth && h == d.PixelHeight {
		copied := false
		if device != nil {
			var drawPointer bool
			copied, drawPointer, err = device.blit(d, unsafe.Slice(pixels, w*h*4))
			if err != nil {
				return nil, err
			}
			if copied {
				showCursor = showCursor && drawPointer
				frames.Add(1)
			}
		}
		if !copied {
			if ok, _, _ := bitBlt.Call(dest, 0, 0, uintptr(w), uintptr(h), src, x, y, copyLayers); ok == 0 {
				return nil, Errorf(CodeCapture, "Windows could not copy the desktop pixels")
			}
		}
	} else {
		const halftone = 4
		if ok, _, _ := setStretchMode.Call(dest, halftone); ok == 0 {
			return nil, errScaleUnsupported
		}
		setBrushOrigin.Call(dest, 0, 0, 0)
		if ok, _, _ := stretchBlt.Call(dest, 0, 0, uintptr(w), uintptr(h), src, x, y, uintptr(d.PixelWidth), uintptr(d.PixelHeight), copyLayers); ok == 0 {
			return nil, errScaleUnsupported
		}
	}
	if showCursor {
		drawSharedCursor(dest, d, w, h)
	}
	if flushed, _, _ := gdiFlush.Call(); flushed == 0 {
		return nil, Errorf(CodeCapture, "Windows could not capture the active desktop")
	}
	if !desktopActive() {
		return nil, unavailableDesktop()
	}
	if err := checkMonitor(d); err != nil {
		return nil, err
	}
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	bgra := unsafe.Slice(pixels, len(img.Pix))
	for i := 0; i < len(bgra); i += 4 {
		img.Pix[i], img.Pix[i+1], img.Pix[i+2], img.Pix[i+3] = bgra[i+2], bgra[i+1], bgra[i], 255
	}
	return img, nil
}

func SinceUserInput() (time.Duration, error) {
	info := struct{ size, last uint32 }{size: 8}
	if ok, _, _ := getLastInputInfo.Call(uintptr(unsafe.Pointer(&info))); ok == 0 {
		return 0, Errorf(CodeInternal, "cannot read Windows input idle time")
	}
	now, _, _ := getTickCount.Call()
	return time.Duration(uint32(now)-info.last) * time.Millisecond, nil
}

// CountInput and CaptureThumbnail exist only on macOS.
var (
	CountInput       func() InputCounts
	CaptureThumbnail func(Display) (Thumbnail, error)
)

func Post(e Event) error {
	if e.Kind == "wait" {
		time.Sleep(time.Duration(e.Ms) * time.Millisecond)
		return nil
	}
	if win32ChordPart(e) {
		return nil
	}
	leave, err := enterDesktop()
	if err != nil {
		return err
	}
	defer leave()
	var desktop Rect
	if e.Kind != "text" && e.Kind != "key_down" {
		desktop = virtualDesktop()
	}
	packet, err := win32Inputs(e, desktop)
	if err != nil || len(packet) == 0 {
		return err
	}
	n, _, _ := sendInput.Call(uintptr(len(packet)), uintptr(unsafe.Pointer(&packet[0])), unsafe.Sizeof(packet[0]))
	if n == 0 {
		return Errorf(CodeInternal, "Windows rejected the input; check the desktop before any further action")
	}
	if n < uintptr(len(packet)) {
		releaseFailure := ""
		if pending := win32PendingKeys(packet[:n]); len(pending) > 0 {
			if !desktopActive() {
				releaseFailure = CodeDesktopUnavailable
			} else if count, _, _ := sendInput.Call(uintptr(len(pending)), uintptr(unsafe.Pointer(&pending[0])), unsafe.Sizeof(pending[0])); count != uintptr(len(pending)) {
				releaseFailure = CodeInternal
			}
		}
		failure := PartialInput(CodeInternal, releaseFailure)
		failure.ButtonPosted = (e.Kind == "mouse_down" || e.Kind == "mouse_up") && n > uintptr(len(e.Modifiers))
		return failure
	}
	return nil
}

func virtualDesktop() Rect {
	metric := func(index uintptr) float64 {
		result, _, _ := getSystemMetrics.Call(index)
		return float64(int32(result))
	}
	return Rect{metric(76), metric(77), metric(78), metric(79)} // SM_*VIRTUALSCREEN
}

// ReleaseAgentInput never sends extra keys alongside a cleanup release.
func ReleaseAgentInput(e Event) error {
	in, err := win32ReleaseButton(e)
	if err != nil {
		return err
	}
	leave, err := enterDesktop()
	if err != nil {
		return err
	}
	defer leave()
	if n, _, _ := sendInput.Call(1, uintptr(unsafe.Pointer(&in)), unsafe.Sizeof(in)); n != 1 {
		return Errorf(CodeInternal, "Windows rejected the mouse button release")
	}
	return nil
}
