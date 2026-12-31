//go:build darwin && cgo

package screen

/*
#cgo CFLAGS: -fobjc-arc
#cgo LDFLAGS: -framework AppKit -framework ApplicationServices -framework CoreGraphics
#include <stdint.h>
#include <stdlib.h>
char *pac_windows_json(void);
int pac_window_focus(int pid, double x, double y, double w, double h, const char *title);
double pac_seconds_since_input(void);
void pac_input_counts(uint32_t *moves, uint32_t *buttons, uint32_t *keys, uint32_t *scrolls);
*/
import "C"

import (
	"encoding/json"
	"math"
	"time"
	"unsafe"
)

// ListWindows 列出屏幕上看得见的普通窗口（CGWindowListCopyWindowInfo），最前面的在前。
// 标题要有「屏幕录制」许可才拿得到。Bounds 和 Display 由调用方按显示器换算。
func ListWindows() ([]Window, error) {
	raw := C.pac_windows_json()
	if raw == nil {
		return nil, Errorf(CodeInternal, "cannot list windows")
	}
	defer C.free(unsafe.Pointer(raw))
	var rows []struct {
		ID    uint32  `json:"id"`
		App   string  `json:"app"`
		PID   int     `json:"pid"`
		Title string  `json:"title"`
		X     float64 `json:"x"`
		Y     float64 `json:"y"`
		W     float64 `json:"w"`
		H     float64 `json:"h"`
	}
	if err := json.Unmarshal([]byte(C.GoString(raw)), &rows); err != nil {
		return nil, Errorf(CodeInternal, "cannot list windows: %v", err)
	}
	out := make([]Window, 0, len(rows))
	for _, r := range rows {
		out = append(out, Window{ID: r.ID, App: r.App, PID: r.PID, Title: r.Title, Points: Rect{r.X, r.Y, r.W, r.H}})
	}
	return out, nil
}

// FocusWindow 把窗口所属的程序切到前台，并用辅助功能把这个窗口提到最前。raised 说是否找到并提起了这个窗口。
func FocusWindow(w Window) (raised bool, err error) {
	title := C.CString(w.Title)
	defer C.free(unsafe.Pointer(title))
	switch C.pac_window_focus(C.int(w.PID), C.double(w.Points.X), C.double(w.Points.Y), C.double(w.Points.Width), C.double(w.Points.Height), title) {
	case 0:
		return true, nil
	case 1:
		return false, nil
	}
	return false, Errorf(CodeInvalid, "window %d no longer exists", w.ID)
}

// SinceUserInput 是距本机最近一次经 HID 系统的键鼠输入过了多久：真实的键鼠，以及在 HID 层注入的事件
// （远控会话转来的人的操作也算）。`screen input` 自己发的事件由调用方按时间排除。
func SinceUserInput() (time.Duration, error) {
	s := float64(C.pac_seconds_since_input())
	if s < 0 || math.IsNaN(s) {
		return 0, Errorf(CodeInternal, "cannot read the input idle time")
	}
	return time.Duration(s * float64(time.Second)), nil
}

// CountInput reads the counters behind SinceUserInput.
func CountInput() InputCounts {
	var moves, buttons, keys, scrolls C.uint32_t
	C.pac_input_counts(&moves, &buttons, &keys, &scrolls)
	return InputCounts{uint32(moves), uint32(buttons), uint32(keys), uint32(scrolls)}
}
