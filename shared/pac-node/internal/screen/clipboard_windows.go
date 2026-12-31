package screen

import (
	"bytes"
	"image/png"
	"runtime"
	"slices"
	"unicode/utf8"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	openClipboard           = user32.NewProc("OpenClipboard")
	closeClipboard          = user32.NewProc("CloseClipboard")
	emptyClipboard          = user32.NewProc("EmptyClipboard")
	getClipboardData        = user32.NewProc("GetClipboardData")
	setClipboardData        = user32.NewProc("SetClipboardData")
	clipboardSequence       = user32.NewProc("GetClipboardSequenceNumber")
	clipboardAvailable      = user32.NewProc("IsClipboardFormatAvailable")
	registerClipboardFormat = user32.NewProc("RegisterClipboardFormatW")
	globalAlloc             = kernel32.NewProc("GlobalAlloc")
	globalFree              = kernel32.NewProc("GlobalFree")
	globalSize              = kernel32.NewProc("GlobalSize")
	globalLock              = kernel32.NewProc("GlobalLock")
	globalUnlock            = kernel32.NewProc("GlobalUnlock")
	dragQueryFile           = windows.NewLazySystemDLL("shell32.dll").NewProc("DragQueryFileW")
	moveMemory              = windows.NewLazySystemDLL("ntdll.dll").NewProc("RtlMoveMemory")
)

const cfUnicodeText = 13

type winClipboard struct {
	// Set only for live sharing. One-shot Agent operations use their own gate.
	authorize func() error
}

func SystemClipboard() (Clipboard, error) { return winClipboard{}, nil }

func (cb winClipboard) ChangeCount() (int64, error) {
	if cb.authorize != nil {
		if err := cb.authorize(); err != nil {
			return 0, err
		}
	}
	if !desktopActive() {
		return 0, unavailableDesktop()
	}
	n, _, _ := clipboardSequence.Call()
	return int64(n), nil
}

func lockClipboard() (func(), error) {
	runtime.LockOSThread()
	if !desktopActive() {
		runtime.UnlockOSThread()
		return nil, unavailableDesktop()
	}
	hwnd := messageWindow()
	if hwnd == 0 {
		runtime.UnlockOSThread()
		return nil, Errorf(CodeInternal, "cannot create a Windows clipboard owner")
	}
	if ok, _, _ := openClipboard.Call(hwnd); ok == 0 {
		destroyWindow.Call(hwnd)
		runtime.UnlockOSThread()
		return nil, Errorf(CodeInternal, "the Windows clipboard is busy")
	}
	return func() {
		closeClipboard.Call()
		destroyWindow.Call(hwnd)
		runtime.UnlockOSThread()
	}, nil
}

// 密码管理器和 Windows 的历史/云剪贴板约定都要遵守。标志损坏时也不返回正文。
func clipboardConcealed() bool {
	for _, name := range []string{
		"Clipboard Viewer Ignore", "ExcludeClipboardContentFromMonitorProcessing",
		"org.nspasteboard.ConcealedType", "org.nspasteboard.TransientType",
		"CanIncludeInClipboardHistory", "CanUploadToCloudClipboard",
	} {
		p, _ := windows.UTF16PtrFromString(name)
		format, _, _ := registerClipboardFormat.Call(uintptr(unsafe.Pointer(p)))
		if format == 0 {
			return true
		}
		if present, _, _ := clipboardAvailable.Call(format); present == 0 {
			continue
		}
		if name != "CanIncludeInClipboardHistory" && name != "CanUploadToCloudClipboard" {
			return true
		}
		h, _, _ := getClipboardData.Call(format)
		size, _, _ := globalSize.Call(h)
		if h == 0 || size < 4 {
			return true
		}
		ptr, _, _ := globalLock.Call(h)
		if ptr == 0 {
			return true
		}
		var flag uint32
		moveMemory.Call(uintptr(unsafe.Pointer(&flag)), ptr, unsafe.Sizeof(flag))
		globalUnlock.Call(h)
		if flag != 1 {
			return true
		}
	}
	return false
}

func (cb winClipboard) Read() (ClipboardText, error) {
	if cb.authorize != nil {
		if err := cb.authorize(); err != nil {
			return ClipboardText{}, err
		}
	}
	unlock, err := lockClipboard()
	if err != nil {
		return ClipboardText{}, err
	}
	defer unlock()
	if clipboardConcealed() {
		return ClipboardText{Concealed: true}, nil
	}
	var text string
	if present, _, _ := clipboardAvailable.Call(cfUnicodeText); present != 0 {
		h, _, _ := getClipboardData.Call(cfUnicodeText)
		size, _, _ := globalSize.Call(h)
		if h == 0 || size < 2 {
			return ClipboardText{}, Errorf(CodeInternal, "cannot read clipboard text")
		}
		ptr, _, _ := globalLock.Call(h)
		if ptr == 0 {
			return ClipboardText{}, Errorf(CodeInternal, "cannot lock clipboard text")
		}
		buf := make([]uint16, min(size/2, MaxClipboardBytes+1))
		moveMemory.Call(uintptr(unsafe.Pointer(&buf[0])), ptr, uintptr(len(buf))*2)
		globalUnlock.Call(h)
		if !slices.Contains(buf, 0) {
			return ClipboardText{}, Errorf(CodeInvalid, "invalid or oversized Windows clipboard text")
		}
		text = windows.UTF16ToString(buf)
		if !utf8.ValidString(text) || len(text) > MaxClipboardBytes {
			return ClipboardText{}, Errorf(CodeInvalid, "invalid or oversized Windows clipboard text")
		}
	}
	count, err := cb.ChangeCount()
	if err != nil {
		return ClipboardText{}, err
	}
	return ClipboardText{Text: text, Count: count}, nil
}

func (cb winClipboard) Write(text string) (int64, error) {
	if len(text) > MaxClipboardBytes || !utf8.ValidString(text) {
		return 0, Errorf(CodeInvalid, "invalid or oversized Windows clipboard text")
	}
	units, err := windows.UTF16FromString(text)
	if err != nil {
		return 0, Errorf(CodeInvalid, "Windows clipboard text cannot contain NUL")
	}
	return cb.replace(clipFormat{cfUnicodeText, unsafe.Slice((*byte)(unsafe.Pointer(&units[0])), len(units)*2)})
}

const (
	cfDIB   = 8
	cfHDROP = 15
	cfDIBV5 = 17
)

func pngFormat() uintptr {
	p, _ := windows.UTF16PtrFromString("PNG")
	id, _, _ := registerClipboardFormat.Call(uintptr(unsafe.Pointer(p)))
	return id
}

func (cb winClipboard) lock() (func(), error) {
	if cb.authorize != nil {
		if err := cb.authorize(); err != nil {
			return nil, err
		}
	}
	return lockClipboard()
}

type clipFormat struct {
	id   uintptr
	data []byte
}

// 先准备好所有内容再清空剪贴板。SetClipboardData 成功后由系统持有内存。
func (cb winClipboard) replace(formats ...clipFormat) (int64, error) {
	handles := make([]uintptr, len(formats))
	defer func() {
		for _, h := range handles {
			if h != 0 {
				globalFree.Call(h)
			}
		}
	}()
	for i, f := range formats {
		if f.id == 0 || len(f.data) == 0 {
			return 0, errClipboardFormat
		}
		const movableZeroed = 0x02 | 0x40
		size := uintptr(len(f.data))
		h, _, _ := globalAlloc.Call(movableZeroed, size)
		if h == 0 {
			return 0, Errorf(CodeInternal, "cannot allocate clipboard data")
		}
		handles[i] = h
		ptr, _, _ := globalLock.Call(h)
		if ptr == 0 {
			return 0, Errorf(CodeInternal, "cannot lock clipboard data")
		}
		moveMemory.Call(ptr, uintptr(unsafe.Pointer(&f.data[0])), size)
		globalUnlock.Call(h)
	}
	unlock, err := cb.lock()
	if err != nil {
		return 0, err
	}
	defer unlock()
	if _, err := cb.ChangeCount(); err != nil {
		return 0, err
	}
	if ok, _, _ := emptyClipboard.Call(); ok == 0 {
		return 0, Errorf(CodeInternal, "cannot replace clipboard contents")
	}
	for i, h := range handles {
		if ok, _, _ := setClipboardData.Call(formats[i].id, h); ok != 0 {
			handles[i] = 0
		} else if i == 0 {
			return 0, Errorf(CodeInternal, "cannot write clipboard data")
		}
	}
	return cb.ChangeCount()
}

func (cb winClipboard) WriteFiles(paths []string) (int64, error) {
	data, err := dropFiles(paths)
	if err != nil {
		return 0, err
	}
	return cb.replace(clipFormat{cfHDROP, data})
}

func (cb winClipboard) ReadFiles() (ClipboardFiles, error) {
	unlock, err := cb.lock()
	if err != nil {
		return ClipboardFiles{}, err
	}
	defer unlock()
	count, err := cb.ChangeCount()
	if err != nil {
		return ClipboardFiles{}, err
	}
	out := ClipboardFiles{Count: count, Concealed: clipboardConcealed()}
	if available, _, _ := clipboardAvailable.Call(cfHDROP); out.Concealed || available == 0 {
		return out, nil
	}
	h, _, _ := getClipboardData.Call(cfHDROP)
	if h == 0 {
		return out, errClipboardFormat
	}
	n, _, _ := dragQueryFile.Call(h, 0xffffffff, 0, 0)
	// 多取一项让会话报告超过上限，不会无界地读取本地列表。
	for i := uintptr(0); i < min(n, 101); i++ {
		length, _, _ := dragQueryFile.Call(h, i, 0, 0)
		if length == 0 || length > 32767 {
			return ClipboardFiles{}, errClipboardFormat
		}
		units := make([]uint16, length+1)
		got, _, _ := dragQueryFile.Call(h, i, uintptr(unsafe.Pointer(&units[0])), length+1)
		path := windows.UTF16ToString(units)
		if got != length || !winLocalFile(path) {
			return ClipboardFiles{}, errClipboardFormat
		}
		out.Paths = append(out.Paths, path)
	}
	return out, nil
}

func (cb winClipboard) WriteImage(data []byte) (int64, error) {
	dib, err := pngDIB(data)
	if err != nil {
		return 0, err
	}
	if id := pngFormat(); id != 0 {
		return cb.replace(clipFormat{id, data}, clipFormat{cfDIB, dib})
	}
	return cb.replace(clipFormat{cfDIB, dib})
}

func (cb winClipboard) imageBytes() (out ClipboardImage, dib bool, err error) {
	unlock, err := cb.lock()
	if err != nil {
		return out, false, err
	}
	defer unlock()
	out.Count, err = cb.ChangeCount()
	if err != nil {
		return out, false, err
	}
	out.Concealed = clipboardConcealed()
	if out.Concealed {
		return out, false, nil
	}
	pngID := pngFormat()
	for _, id := range []uintptr{pngID, cfDIBV5, cfDIB} {
		if id == 0 {
			continue
		}
		if available, _, _ := clipboardAvailable.Call(id); available == 0 {
			continue
		}
		h, _, _ := getClipboardData.Call(id)
		if h == 0 {
			continue
		}
		size, _, _ := globalSize.Call(h)
		if size == 0 {
			continue
		}
		if size > winDIBLimit || (id == pngID && size > MaxClipboardImage) {
			out.PNG = make([]byte, MaxClipboardImage+1)
			return out, false, nil
		}
		ptr, _, _ := globalLock.Call(h)
		if ptr == 0 {
			continue
		}
		out.PNG = make([]byte, size)
		moveMemory.Call(uintptr(unsafe.Pointer(&out.PNG[0])), ptr, size)
		globalUnlock.Call(h)
		return out, id != pngID, nil
	}
	return out, false, nil
}

func (cb winClipboard) ReadImage() (ClipboardImage, error) {
	// 在关闭系统剪贴板后转换，以免阻塞其他应用。
	out, dib, err := cb.imageBytes()
	if err != nil || len(out.PNG) == 0 {
		return out, err
	}
	if dib {
		out.PNG, err = dibPNG(out.PNG)
	} else if len(out.PNG) <= MaxClipboardImage {
		cfg, err := png.DecodeConfig(bytes.NewReader(out.PNG))
		if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > winClipboardPixels/cfg.Height {
			return ClipboardImage{}, errClipboardFormat
		}
	}
	return out, err
}

var _ FileClipboard = (*WindowsShare)(nil)
var _ ImageClipboard = (*WindowsShare)(nil)
