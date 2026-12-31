//go:build darwin && cgo

package screen

/*
#cgo CFLAGS: -fobjc-arc -Wno-deprecated-declarations
#cgo LDFLAGS: -framework AppKit -framework CoreGraphics
#include <stdint.h>
#include <stdlib.h>
int pac_cursor_current(uint64_t last, uint64_t *id, double *width, double *height,
	double *hotX, double *hotY, unsigned char **png, long *pngLength);
*/
import "C"

import (
	"unsafe"
)

// SystemCursor 是 AppKit 的当前系统光标：箭头、I 形、手型、缩放、各应用自定义的形状。
// 任意线程都能调（实测在共享进程的后台队列上工作）。
func SystemCursor() (CursorSource, error) { return systemCursor{}, nil }

type systemCursor struct{}

func (systemCursor) Current(last uint64) (CursorShape, error) {
	var id C.uint64_t
	var w, h, hx, hy C.double
	var png *C.uchar
	var pngLen C.long
	if C.pac_cursor_current(C.uint64_t(last), &id, &w, &h, &hx, &hy, &png, &pngLen) != 0 {
		return CursorShape{}, Errorf(CodeInternal, "cannot read the system cursor")
	}
	shape := CursorShape{
		ID: uint64(id), Width: float64(w), Height: float64(h),
		HotX: float64(hx), HotY: float64(hy),
	}
	if png != nil {
		defer C.free(unsafe.Pointer(png))
		if pngLen > 0 && pngLen <= 1<<30 {
			shape.PNG = C.GoBytes(unsafe.Pointer(png), C.int(pngLen))
		}
	}
	return shape, nil
}
