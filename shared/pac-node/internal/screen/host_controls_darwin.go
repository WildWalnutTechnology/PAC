//go:build darwin && cgo

package screen

/*
#cgo CFLAGS: -fobjc-arc
#cgo LDFLAGS: -framework AppKit -framework CoreAudio
#include <stdint.h>
#include <stdlib.h>
int pac_lock_available(void);
int pac_lock_screen(void);
uint32_t pac_output_device(void);
int pac_output_muted(uint32_t device);
int pac_output_set_muted(uint32_t device, int muted);
int pac_virtual_available(void);
uint32_t pac_virtual_add(int slot, int width, int height, int hidpi);
int pac_virtual_remove(uint32_t display);
void pac_virtual_retina(uint32_t display, int width, int height);
int pac_clipboard_read_image(void **data, long *length, long *count);
long pac_clipboard_write_image(const void *data, long length);
int pac_clipboard_read_files(char **paths, long *length, long *count);
long pac_clipboard_write_files(const char *paths, long length);
*/
import "C"

import (
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unsafe"
)

// LockScreen 立即锁定这台 Mac。
func LockScreen() error {
	if C.pac_lock_screen() != 0 {
		return Errorf(CodeInternal, "cannot lock this Mac")
	}
	return nil
}

// LockAvailable 只查系统接口在不在，不锁屏。
func LockAvailable() bool { return C.pac_lock_available() != 0 }

type hostMute struct{ held map[uint32]bool }

// NewHostMute 用 CoreAudio 给默认输出静音。采集走 ScreenCaptureKit，不受影响。
func NewHostMute() HostMute { return &hostMute{held: map[uint32]bool{}} }

func (m *hostMute) Hold() error {
	device := uint32(C.pac_output_device())
	if device == 0 {
		return Errorf(CodeUnsupported, "this Mac has no audio output")
	}
	if _, ok := m.held[device]; ok {
		return nil
	}
	was := C.pac_output_muted(C.uint32_t(device))
	if was < 0 {
		return Errorf(CodeUnsupported, "this audio output cannot be muted")
	}
	if was == 0 && C.pac_output_set_muted(C.uint32_t(device), 1) != 0 {
		return Errorf(CodeInternal, "cannot mute the audio output")
	}
	m.held[device] = was != 0
	return nil
}

func (m *hostMute) Restore() {
	for device, was := range m.held {
		if !was {
			C.pac_output_set_muted(C.uint32_t(device), 0)
		}
	}
	clear(m.held)
}

type virtualDisplays struct {
	mu     sync.Mutex
	slots  [MaxVirtualDisplays]uint32
	closed bool
}

// NewVirtualDisplays 在系统不提供虚拟屏接口时返回 nil。虚拟屏属于本进程，进程退出时系统也会删掉它。
func NewVirtualDisplays() VirtualDisplays {
	if C.pac_virtual_available() == 0 {
		return nil
	}
	return &virtualDisplays{}
}

func (v *virtualDisplays) Add(width, height int, scale float64) (uint32, error) {
	v.mu.Lock()
	defer v.mu.Unlock()
	slot := slices.Index(v.slots[:], 0)
	if v.closed || slot < 0 {
		return 0, Errorf(CodeInvalid, "no virtual display is available")
	}
	hidpi := C.int(0)
	if scale >= 1.5 {
		hidpi = 1
	}
	id := uint32(C.pac_virtual_add(C.int(slot+1), C.int(width), C.int(height), hidpi))
	if id == 0 {
		return 0, Errorf(CodeInternal, "cannot create a virtual display")
	}
	v.slots[slot] = id
	// 系统异步重排显示器：等新屏出现在列表里再返回。
	if !waitForDisplay(id, true) {
		C.pac_virtual_remove(C.uint32_t(id))
		v.slots[slot] = 0
		return 0, Errorf(CodeInternal, "the virtual display did not come online")
	}
	if hidpi != 0 {
		C.pac_virtual_retina(C.uint32_t(id), C.int(width), C.int(height))
		waitForDisplay(id, true)
	}
	return id, nil
}

func (v *virtualDisplays) Remove(id uint32) error {
	v.mu.Lock()
	defer v.mu.Unlock()
	slot := slices.Index(v.slots[:], id)
	if id == 0 || slot < 0 {
		return Errorf(CodeInvalid, "no such virtual display")
	}
	C.pac_virtual_remove(C.uint32_t(id))
	v.slots[slot] = 0
	waitForDisplay(id, false)
	return nil
}

func (v *virtualDisplays) Close() {
	v.mu.Lock()
	defer v.mu.Unlock()
	v.closed = true
	for i, id := range v.slots {
		if id != 0 {
			C.pac_virtual_remove(C.uint32_t(id))
			v.slots[i] = 0
		}
	}
}

// waitForDisplay 等 id 出现或消失，之后布局连续三次不变才算稳定。
func waitForDisplay(id uint32, present bool) bool {
	var last []Display
	stable := 0
	for deadline := time.Now().Add(4 * time.Second); time.Now().Before(deadline); time.Sleep(100 * time.Millisecond) {
		displays, err := Displays()
		found := slices.ContainsFunc(displays, func(d Display) bool { return d.ID == id })
		if err != nil || found != present || !slices.Equal(displays, last) {
			last, stable = displays, 0
			continue
		}
		if stable++; stable >= 3 {
			return true
		}
	}
	return false
}

func (pasteboard) ReadImage() (ClipboardImage, error) {
	var data unsafe.Pointer
	var length, count C.long
	status := C.pac_clipboard_read_image(&data, &length, &count)
	if data != nil {
		defer C.free(data)
	}
	switch status {
	case 0:
		return ClipboardImage{PNG: C.GoBytes(data, C.int(length)), Count: int64(count)}, nil
	case 1:
		return ClipboardImage{Concealed: true, Count: int64(count)}, nil
	case 2:
		return ClipboardImage{Count: int64(count)}, nil
	}
	return ClipboardImage{}, Errorf(CodeInternal, "cannot read the clipboard image")
}

func (pasteboard) WriteImage(png []byte) (int64, error) {
	if len(png) == 0 || len(png) > MaxClipboardImage {
		return 0, Errorf(CodeInvalid, "invalid clipboard image")
	}
	count := C.pac_clipboard_write_image(unsafe.Pointer(&png[0]), C.long(len(png)))
	if count < 0 {
		return 0, Errorf(CodeInternal, "cannot write the clipboard image")
	}
	return int64(count), nil
}

func (pasteboard) ReadFiles() (ClipboardFiles, error) {
	var paths *C.char
	var length, count C.long
	status := C.pac_clipboard_read_files(&paths, &length, &count)
	if paths != nil {
		defer C.free(unsafe.Pointer(paths))
	}
	switch status {
	case 0:
		// 以 NUL 分隔：文件名里不会有它。
		list := strings.Split(strings.TrimSuffix(C.GoStringN(paths, C.int(length)), "\x00"), "\x00")
		return ClipboardFiles{Paths: list, Count: int64(count)}, nil
	case 1:
		return ClipboardFiles{Concealed: true, Count: int64(count)}, nil
	case 2:
		return ClipboardFiles{Count: int64(count)}, nil
	}
	return ClipboardFiles{}, Errorf(CodeInternal, "cannot read the copied files")
}

func (pasteboard) WriteFiles(paths []string) (int64, error) {
	for _, p := range paths {
		if !filepath.IsAbs(p) || strings.ContainsRune(p, 0) {
			return 0, Errorf(CodeInvalid, "invalid clipboard file")
		}
	}
	if len(paths) == 0 {
		return 0, Errorf(CodeInvalid, "no clipboard files")
	}
	joined := strings.Join(paths, "\x00") + "\x00"
	text := C.CString(joined)
	defer C.free(unsafe.Pointer(text))
	count := C.pac_clipboard_write_files(text, C.long(len(joined)))
	if count < 0 {
		return 0, Errorf(CodeInternal, "cannot put the files on the clipboard")
	}
	return int64(count), nil
}
