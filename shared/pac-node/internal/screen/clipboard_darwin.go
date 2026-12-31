//go:build darwin && cgo

package screen

/*
#cgo CFLAGS: -fobjc-arc
#cgo LDFLAGS: -framework AppKit
#include <stdlib.h>
long pac_clipboard_change_count(void);
int pac_clipboard_read(char **text, long *length, long *count);
long pac_clipboard_write(const char *text, long length);
*/
import "C"

import "unsafe"

// SystemClipboard 是 NSPasteboard 的通用剪贴板。
func SystemClipboard() (Clipboard, error) { return pasteboard{}, nil }

type pasteboard struct{}

func (pasteboard) ChangeCount() (int64, error) { return int64(C.pac_clipboard_change_count()), nil }

func (pasteboard) Read() (ClipboardText, error) {
	var text *C.char
	var length, count C.long
	status := C.pac_clipboard_read(&text, &length, &count)
	if text != nil {
		defer C.free(unsafe.Pointer(text))
	}
	switch status {
	case 0:
		return ClipboardText{Text: C.GoStringN(text, C.int(length)), Count: int64(count)}, nil
	case 1:
		return ClipboardText{Concealed: true, Count: int64(count)}, nil
	case 2:
		return ClipboardText{Count: int64(count)}, nil // 没有文字（图片、文件……）
	}
	return ClipboardText{}, Errorf(CodeInternal, "cannot read the clipboard")
}

func (pasteboard) Write(text string) (int64, error) {
	data := C.CString(text)
	defer C.free(unsafe.Pointer(data))
	count := C.pac_clipboard_write(data, C.long(len(text)))
	if count < 0 {
		return 0, Errorf(CodeInternal, "cannot write the clipboard")
	}
	return int64(count), nil
}
