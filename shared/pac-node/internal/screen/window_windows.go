package screen

import (
	"path/filepath"
	"runtime"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	getWindowRect       = user32.NewProc("GetWindowRect")
	getWindowText       = user32.NewProc("GetWindowTextW")
	setForegroundWindow = user32.NewProc("SetForegroundWindow")
	isIconic            = user32.NewProc("IsIconic")
	windowAttribute     = windows.NewLazySystemDLL("dwmapi.dll").NewProc("DwmGetWindowAttribute")
	createWindow        = user32.NewProc("CreateWindowExW")
	destroyWindow       = user32.NewProc("DestroyWindow")
	loadIcon            = user32.NewProc("LoadIconW")
	notifyIcon          = windows.NewLazySystemDLL("shell32.dll").NewProc("Shell_NotifyIconW")
)

func windowApp(pid uint32) string {
	process, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return ""
	}
	defer windows.CloseHandle(process)
	var buf [512]uint16
	n := uint32(len(buf))
	if windows.QueryFullProcessImageName(process, 0, &buf[0], &n) != nil || n == 0 {
		return ""
	}
	return filepath.Base(windows.UTF16ToString(buf[:n]))
}

func visibleWindow(hwnd windows.HWND) bool {
	if !windows.IsWindowVisible(hwnd) {
		return false
	}
	if minimized, _, _ := isIconic.Call(uintptr(hwnd)); minimized != 0 {
		return false
	}
	var cloaked uint32
	const dwmwaCloaked = 14
	status, _, _ := windowAttribute.Call(uintptr(hwnd), dwmwaCloaked, uintptr(unsafe.Pointer(&cloaked)), unsafe.Sizeof(cloaked))
	return status == 0 && cloaked == 0
}

var windowCallback = windows.NewCallback(func(hwnd windows.HWND, out *[]Window) uintptr {
	if !visibleWindow(hwnd) {
		return 1
	}
	var rect windows.Rect
	ok, _, _ := getWindowRect.Call(uintptr(hwnd), uintptr(unsafe.Pointer(&rect)))
	if ok == 0 || rect.Left >= rect.Right || rect.Top >= rect.Bottom {
		return 1
	}
	var title [1024]uint16
	n, _, _ := getWindowText.Call(uintptr(hwnd), uintptr(unsafe.Pointer(&title[0])), uintptr(len(title)))
	if n == 0 {
		return 1
	}
	var pid uint32
	if _, err := windows.GetWindowThreadProcessId(hwnd, &pid); err != nil {
		return 1
	}
	*out = append(*out, Window{
		ID: uint32(hwnd), PID: int(pid), App: windowApp(pid), Title: windows.UTF16ToString(title[:n]),
		Points: Rect{float64(rect.Left), float64(rect.Top), float64(rect.Right - rect.Left), float64(rect.Bottom - rect.Top)},
	})
	return 1
})

func ListWindows() ([]Window, error) {
	leave, err := enterDesktop()
	if err != nil {
		return nil, err
	}
	defer leave()
	out := []Window{}
	if err := windows.EnumWindows(windowCallback, unsafe.Pointer(&out)); err != nil {
		return nil, Errorf(CodeInternal, "cannot list Windows desktop windows: %v", err)
	}
	if !desktopActive() {
		return nil, unavailableDesktop()
	}
	return out, nil
}

func FocusWindow(w Window) (bool, error) {
	leave, err := enterDesktop()
	if err != nil {
		return false, err
	}
	defer leave()
	hwnd := windows.HWND(int32(w.ID))
	var pid uint32
	if _, err := windows.GetWindowThreadProcessId(hwnd, &pid); err != nil || int(pid) != w.PID || !visibleWindow(hwnd) {
		return false, Errorf(CodeInvalid, "window %d is no longer visible", w.ID)
	}
	// Windows 可能拒绝后台程序切换前台窗口，保留系统的决定。
	setForegroundWindow.Call(uintptr(hwnd))
	return windows.GetForegroundWindow() == hwnd, nil
}

// OpenClipboard 写入时和托盘通知都需要由当前线程持有的窗口，消息窗口不占焦点。
func messageWindow() uintptr {
	class, _ := windows.UTF16PtrFromString("STATIC")
	hwnd, _, _ := createWindow.Call(0, uintptr(unsafe.Pointer(class)), 0, 0, 0, 0, 0, 0, ^uintptr(2), 0, 0, 0) // HWND_MESSAGE
	return hwnd
}

// 一轮操作开始时尽力发出系统通知，不弹出会抢占焦点的对话框。
func Notify(title, body string) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	hwnd := messageWindow()
	if hwnd == 0 {
		return
	}
	defer destroyWindow.Call(hwnd)
	const (
		nifIcon     = 0x02
		nifInfo     = 0x10
		nifRealtime = 0x40
	)
	var data struct {
		size                uint32
		window              uintptr
		id, flags, callback uint32
		icon                uintptr
		tip                 [128]uint16
		state, stateMask    uint32
		body                [256]uint16
		timeout             uint32
		title               [64]uint16
		infoFlags           uint32
		guid                windows.GUID
		balloonIcon         uintptr
	}
	data.size = uint32(unsafe.Sizeof(data))
	data.window, data.id, data.flags = hwnd, 1, nifIcon|nifInfo|nifRealtime
	data.icon, _, _ = loadIcon.Call(0, 32512) // IDI_APPLICATION
	data.infoFlags = 1                        // NIIF_INFO
	copy(data.title[:len(data.title)-1], utf16.Encode([]rune(title)))
	copy(data.body[:len(data.body)-1], utf16.Encode([]rune(body)))
	notifyIcon.Call(0, uintptr(unsafe.Pointer(&data))) // NIM_ADD
}
