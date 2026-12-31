package screen

import (
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	getCursorInfo    = user32.NewProc("GetCursorInfo")
	getIconInfo      = user32.NewProc("GetIconInfo")
	drawIconEx       = user32.NewProc("DrawIconEx")
	getObject        = gdi32.NewProc("GetObjectW")
	getDIBits        = gdi32.NewProc("GetDIBits")
	getDPIForMonitor = windows.NewLazySystemDLL("shcore.dll").NewProc("GetDpiForMonitor")
)

const cursorShowing = 1

type winCursorInfo struct {
	size, flags uint32
	handle      uintptr
	x, y        int32
}

type winIconInfo struct {
	isIcon, hotX, hotY uint32
	mask, color        uintptr
}

func readCursorInfo() (winCursorInfo, bool) {
	var info winCursorInfo
	info.size = uint32(unsafe.Sizeof(info))
	ok, _, _ := getCursorInfo.Call(uintptr(unsafe.Pointer(&info)))
	return info, ok != 0
}

// GetIconInfo 每次都复制两张位图，用完必须 close。
func readIconInfo(handle uintptr) (winIconInfo, bool) {
	var icon winIconInfo
	ok, _, _ := getIconInfo.Call(handle, uintptr(unsafe.Pointer(&icon)))
	return icon, ok != 0
}

func (i winIconInfo) close() {
	for _, bitmap := range [...]uintptr{i.mask, i.color} {
		if bitmap != 0 {
			deleteObject.Call(bitmap)
		}
	}
}

// Current 读系统光标此刻的形状，和采集、输入一样要求机主仍允许控制。
// 画面里不再带光标时，控制端照这个形状画。
func (s *WindowsShare) Current(last uint64) (CursorShape, error) {
	if err := s.control(); err != nil {
		return CursorShape{}, err
	}
	leave, err := enterDesktop()
	if err != nil {
		return CursorShape{}, err
	}
	defer leave()
	unreadable := Errorf(CodeInternal, "cannot read the Windows cursor")
	info, ok := readCursorInfo()
	if !ok {
		return CursorShape{}, unreadable
	}
	if info.flags != cursorShowing || info.handle == 0 {
		// 触摸或手写时系统收起光标（CURSOR_SUPPRESSED），没接鼠标的电脑一直不显示。
		// 这两种都不是应用要藏，控制端保留上一个形状，否则找不到指针。
		const mousePresent = 19 // SM_MOUSEPRESENT
		if present, _, _ := getSystemMetrics.Call(mousePresent); info.flags > cursorShowing || present == 0 {
			return CursorShape{}, unreadable
		}
		return win32HiddenCursor(last)
	}
	icon, ok := readIconInfo(info.handle)
	if !ok {
		return CursorShape{}, unreadable
	}
	defer icon.close()
	mask, w, h := bitmapPixels(icon.mask)
	var pixels []byte
	if icon.color != 0 {
		if pixels, w, h = bitmapPixels(icon.color); pixels == nil {
			return CursorShape{}, unreadable
		}
	} else {
		h /= 2
	}
	img := win32CursorImage(mask, pixels, w, h)
	if img == nil {
		return CursorShape{}, unreadable
	}
	return win32CursorShape(img, int(icon.hotX), int(icon.hotY), s.cursorDPI(info), last)
}

func (s *WindowsShare) cursorDPI(info winCursorInfo) int {
	var x, y uint32
	d := winShareDisplay(s.allowedDisplays(), Event{X: float64(info.x), Y: float64(info.y)})
	if d.Index != 0 && getDPIForMonitor.Find() == nil {
		const effective = 0 // MDT_EFFECTIVE_DPI
		if hr, _, _ := getDPIForMonitor.Call(uintptr(int32(d.ID)), effective, uintptr(unsafe.Pointer(&x)), uintptr(unsafe.Pointer(&y))); hr == 0 && x > 0 {
			return int(x)
		}
	}
	dpi, _, _ := getSystemDPI.Call()
	return int(dpi)
}

// bitmapPixels 把任意位深的 GDI 位图读成从上往下的 32 位 BGRA。
func bitmapPixels(bitmap uintptr) ([]byte, int, int) {
	var info struct {
		kind, width, height, stride int32
		planes, bpp                 uint16
		bits                        uintptr
	}
	const maxEdge = 512
	if ok, _, _ := getObject.Call(bitmap, unsafe.Sizeof(info), uintptr(unsafe.Pointer(&info))); ok == 0 ||
		info.width <= 0 || info.height <= 0 || info.width > maxEdge || info.height > 2*maxEdge {
		return nil, 0, 0
	}
	dc, _, _ := getDC.Call(0)
	if dc == 0 {
		return nil, 0, 0
	}
	defer releaseDC.Call(0, dc)
	header := winBitmapHeader{size: 40, width: info.width, height: -info.height, planes: 1, bpp: 32}
	pixels := make([]byte, int(info.width)*int(info.height)*4)
	if n, _, _ := getDIBits.Call(dc, bitmap, 0, uintptr(info.height), uintptr(unsafe.Pointer(&pixels[0])), uintptr(unsafe.Pointer(&header)), 0); n != uintptr(info.height) {
		return nil, 0, 0
	}
	return pixels, int(info.width), int(info.height)
}

// GDI captures desktop pixels without the hardware cursor. Draw its current
// shape and hot spot into the selected, possibly scaled, monitor only.
func drawSharedCursor(dest uintptr, d Display, w, h int) {
	cursor, ok := readCursorInfo()
	if !ok || cursor.flags != cursorShowing || cursor.handle == 0 {
		return
	}
	icon, ok := readIconInfo(cursor.handle)
	if !ok {
		return
	}
	defer icon.close()
	cx, _, _ := getSystemMetrics.Call(13)
	cy, _, _ := getSystemMetrics.Call(14)
	x := (int(cursor.x) - int(icon.hotX) - int(d.X)) * w / d.PixelWidth
	y := (int(cursor.y) - int(icon.hotY) - int(d.Y)) * h / d.PixelHeight
	width, height := max(1, int(cx)*w/d.PixelWidth), max(1, int(cy)*h/d.PixelHeight)
	drawIconEx.Call(dest, uintptr(x), uintptr(y), cursor.handle, uintptr(width), uintptr(height), 0, 0, 3)
}
