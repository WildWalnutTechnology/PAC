//go:build darwin && cgo

package screen

/*
#cgo CFLAGS: -Wno-deprecated-declarations
#cgo LDFLAGS: -framework CoreGraphics -framework ApplicationServices -framework CoreFoundation
#include <ApplicationServices/ApplicationServices.h>
#include <dispatch/dispatch.h>
#include "snapshot_darwin.h"

typedef struct {
	uint32_t id;
	int main;
	double x, y, w, h;
	int pw, ph;
} pac_display;

static int pac_displays(pac_display *out, int max) {
	CGDirectDisplayID ids[16];
	uint32_t n = 0;
	if (CGGetActiveDisplayList(16, ids, &n) != kCGErrorSuccess) return -1;
	int count = 0;
	for (uint32_t i = 0; i < n && count < max; i++) {
		CGRect b = CGDisplayBounds(ids[i]);
		pac_display d = { ids[i], CGDisplayIsMain(ids[i]) ? 1 : 0, b.origin.x, b.origin.y, b.size.width, b.size.height, 0, 0 };
		CGDisplayModeRef mode = CGDisplayCopyDisplayMode(ids[i]);
		if (mode != NULL) {
			d.pw = (int)CGDisplayModeGetPixelWidth(mode);
			d.ph = (int)CGDisplayModeGetPixelHeight(mode);
			CGDisplayModeRelease(mode);
		}
		// 旋转了 90 或 270 度的显示器：模式的宽高是没转之前的。
		if ((d.pw > d.ph) != (d.w > d.h)) { int t = d.pw; d.pw = d.ph; d.ph = t; }
		if (d.pw <= 0 || d.ph <= 0) { d.pw = (int)d.w; d.ph = (int)d.h; }
		out[count++] = d;
	}
	return count;
}

static int pac_screen_ok(void) { return CGPreflightScreenCaptureAccess() ? 1 : 0; }
static int pac_post_ok(void) { return (AXIsProcessTrusted() || CGPreflightPostEventAccess()) ? 1 : 0; }

static CGEventSourceRef pac_src = NULL;
static void pac_init_event_source(void *ctx) {
	(void)ctx;
	pac_src = CGEventSourceCreate(kCGEventSourceStatePrivate);
	if (pac_src == NULL) {
		pac_src = CGEventSourceCreate(kCGEventSourceStateHIDSystemState);
	}
	if (pac_src != NULL) {
		CGEventSourceSetLocalEventsSuppressionInterval(pac_src, 0.0);
	}
}

static CGEventSourceRef pac_event_source(void) {
	static dispatch_once_t once = 0;
	dispatch_once_f(&once, NULL, pac_init_event_source);
	return pac_src;
}

static void pac_post(CGEventRef e, uint64_t flags) {
	if (e == NULL) return;
	CGEventSetFlags(e, (CGEventFlags)(flags | (uint64_t)kCGEventFlagMaskNonCoalesced));
	CGEventPost(kCGHIDEventTap, e);
	CFRelease(e);
}

// kind: 0 move, 1 down, 2 up, 3 drag。button: 0 left, 1 right, 2 middle。
static int pac_mouse(int kind, int button, double x, double y, int clicks, uint64_t flags) {
	static const CGEventType types[4][3] = {
		{ kCGEventMouseMoved, kCGEventMouseMoved, kCGEventMouseMoved },
		{ kCGEventLeftMouseDown, kCGEventRightMouseDown, kCGEventOtherMouseDown },
		{ kCGEventLeftMouseUp, kCGEventRightMouseUp, kCGEventOtherMouseUp },
		{ kCGEventLeftMouseDragged, kCGEventRightMouseDragged, kCGEventOtherMouseDragged },
	};
	CGEventRef e = CGEventCreateMouseEvent(pac_event_source(), types[kind][button], CGPointMake(x, y), (CGMouseButton)button);
	if (e == NULL) return 0;
	if (clicks > 0) CGEventSetIntegerValueField(e, kCGMouseEventClickState, clicks);
	pac_post(e, flags);
	return 1;
}

// A cleanup release must not move a person's pointer back to an old drag coordinate.
static int pac_release_mouse(int button) {
	CGEventRef current = CGEventCreate(NULL);
	if (current == NULL) return 0;
	CGPoint point = CGEventGetLocation(current);
	CFRelease(current);
	return pac_mouse(2, button, point.x, point.y, 0, 0);
}

// 像素滚动是连续的，和触控板一样；行滚动和滚轮一样。
static void pac_scroll(int dy, int dx, int precise, uint64_t flags) {
	pac_post(CGEventCreateScrollWheelEvent(pac_event_source(), precise ? kCGScrollEventUnitPixel : kCGScrollEventUnitLine, 2, dy, dx), flags);
}

static int pac_is_modifier_key(int code) {
	switch (code) {
	case 54: // RightCommand
	case 55: // Command
	case 56: // Shift
	case 58: // Option
	case 59: // Control
	case 60: // RightShift
	case 61: // RightOption
	case 62: // RightControl
	case 63: // Fn
		return 1;
	default:
		return 0;
	}
}

static uint64_t pac_key_extra_flags(int code) {
	switch (code) {
	case 123: // LeftArrow
	case 124: // RightArrow
	case 125: // DownArrow
	case 126: // UpArrow
		return (uint64_t)kCGEventFlagMaskNumericPad | (uint64_t)kCGEventFlagMaskSecondaryFn;
	case 114: // Help / Insert
	case 115: // Home
	case 116: // PageUp
	case 117: // ForwardDelete
	case 119: // End
	case 121: // PageDown
	case 122: // F1
	case 120: // F2
	case 99:  // F3
	case 118: // F4
	case 96:  // F5
	case 97:  // F6
	case 98:  // F7
	case 100: // F8
	case 101: // F9
	case 109: // F10
	case 103: // F11
	case 111: // F12
	case 105: // F13
	case 107: // F14
	case 113: // F15
	case 106: // F16
	case 64:  // F17
	case 79:  // F18
	case 80:  // F19
	case 90:  // F20
		return (uint64_t)kCGEventFlagMaskSecondaryFn;
	case 65: // KeypadDecimal
	case 67: // KeypadMultiply
	case 69: // KeypadPlus
	case 71: // KeypadClear / NumLock
	case 75: // KeypadDivide
	case 76: // KeypadEnter
	case 78: // KeypadMinus
	case 81: // KeypadEquals
	case 82: // Keypad0
	case 83: // Keypad1
	case 84: // Keypad2
	case 85: // Keypad3
	case 86: // Keypad4
	case 87: // Keypad5
	case 88: // Keypad6
	case 89: // Keypad7
	case 91: // Keypad8
	case 92: // Keypad9
		return (uint64_t)kCGEventFlagMaskNumericPad;
	default:
		return 0;
	}
}

static int pac_key(int code, int down, uint64_t flags) {
	CGEventRef e = CGEventCreateKeyboardEvent(pac_event_source(), (CGKeyCode)code, down ? true : false);
	if (e == NULL) return 0;
	if (pac_is_modifier_key(code)) {
		CGEventSetType(e, kCGEventFlagsChanged);
	}
	pac_post(e, flags | pac_key_extra_flags(code));
	return 1;
}

static int pac_text(const UniChar *text, int length) {
	CGEventRef down = CGEventCreateKeyboardEvent(pac_event_source(), 0, true);
	if (down == NULL) return 0;
	CGEventRef up = CGEventCreateKeyboardEvent(pac_event_source(), 0, false);
	if (up == NULL) {
		CFRelease(down);
		return 0;
	}
	CGEventKeyboardSetUnicodeString(down, length, text);
	CGEventKeyboardSetUnicodeString(up, length, text);
	pac_post(down, 0);
	pac_post(up, 0);
	return 1;
}
*/
import "C"

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/png"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf16"
	"unsafe"
)

// Supported 说这个程序能不能截屏和发键鼠事件。
func Supported() bool { return true }

// Displays 列出在用的显示器，主显示器排第一。
func Displays() ([]Display, error) {
	var raw [16]C.pac_display
	n := int(C.pac_displays(&raw[0], 16))
	if n <= 0 {
		return nil, Errorf(CodeNoDisplay, "this device has no active display (no one is logged in to the desktop, or the displays are off)")
	}
	out := make([]Display, 0, n)
	for i := 0; i < n; i++ {
		d := raw[i]
		disp := Display{
			ID: uint32(d.id), Main: d.main != 0,
			X: float64(d.x), Y: float64(d.y), Width: float64(d.w), Height: float64(d.h),
			PixelWidth: int(d.pw), PixelHeight: int(d.ph),
		}
		if disp.Width > 0 {
			disp.Scale = float64(disp.PixelWidth) / disp.Width
		}
		if disp.Main {
			out = append([]Display{disp}, out...)
		} else {
			out = append(out, disp)
		}
	}
	for i := range out {
		out[i].Index = i + 1
	}
	return out, nil
}

// RequestPermission is called only for an explicit click in PAC. The prompt
// is asynchronous. A fresh screen info process reports the actual grant.
func RequestPermission(name string) {
	switch name {
	case "accessibility":
		C.CGRequestPostEventAccess()
	case "screen-recording":
		C.CGRequestScreenCaptureAccess()
	}
}

// Check 不弹任何窗口，只问现在有没有许可。
func Check() Permissions {
	return Permissions{ScreenRecording: C.pac_screen_ok() != 0, Accessibility: C.pac_post_ok() != 0}
}

// CheckAgentDisplay rechecks the recorded display and the local session before
// sharing pixels or acting on them. It never asks for permission or wakes a display.
func CheckAgentDisplay(d Display) error {
	if C.pac_screen_ok() == 0 {
		return DeniedScreenRecording()
	}
	return checkAgentDesktop(d)
}

// The original input-only CLI does not require permission to capture pixels.
func CheckAgentInputDisplay(d Display, requireScreen bool) error {
	if C.pac_post_ok() == 0 {
		return DeniedAccessibility()
	}
	if requireScreen {
		return CheckAgentDisplay(d)
	}
	return checkAgentDesktop(d)
}

func checkAgentDesktop(d Display) error {
	id := C.CGDirectDisplayID(d.ID)
	bounds := C.CGDisplayBounds(id)
	if C.CGDisplayIsActive(id) == 0 || float64(bounds.origin.x) != d.X || float64(bounds.origin.y) != d.Y ||
		float64(bounds.size.width) != d.Width || float64(bounds.size.height) != d.Height {
		return Errorf(CodeSnapshotRequired, "Mac display %d changed; check displays and take a fresh screenshot", d.Index)
	}
	if C.CGDisplayIsAsleep(id) != 0 || C.pac_agent_desktop_unlocked() == 0 {
		return Errorf(CodeDesktopUnavailable, "this Mac requires an active, awake and unlocked desktop")
	}
	return nil
}

// CaptureJPEG asks WindowServer for only the pixels needed by this snapshot.
// A nil result without an error means this Mac needs the full-resolution Capture path.
func CaptureJPEG(d Display, space Space) ([]byte, error) { return snapshot(d, space, 0) }

// CaptureThumbnail returns no pixels on a Mac that needs the Capture path.
func CaptureThumbnail(d Display) (Thumbnail, error) {
	space := SpaceFor(d, thumbnailWidth)
	pixels, err := snapshot(d, space, 1)
	return Thumbnail{Width: space.ImageWidth, Pixels: pixels}, err
}

func snapshot(d Display, space Space, pixels C.int) ([]byte, error) {
	if err := CheckAgentDisplay(d); err != nil {
		return nil, err
	}
	var status C.int
	data := C.pac_snapshot(C.CGDirectDisplayID(d.ID), C.size_t(space.ImageWidth), C.size_t(space.ImageHeight), pixels, &status)
	if data != 0 {
		defer C.CFRelease(C.CFTypeRef(data))
	}
	switch status {
	case C.PAC_SNAPSHOT_FALLBACK:
		return nil, nil
	case C.PAC_SNAPSHOT_DENIED:
		return nil, DeniedScreenRecording()
	case C.PAC_SNAPSHOT_BLANK:
		return nil, Errorf(CodeBlank, "the screenshot is blank; check whether the display is awake and unlocked")
	case C.PAC_SNAPSHOT_DISPLAY_GONE:
		return nil, Errorf(CodeSnapshotRequired, "Mac display %d is no longer available; check displays and take a fresh screenshot", d.Index)
	case C.PAC_SNAPSHOT_OK:
		if err := CheckAgentDisplay(d); err != nil {
			return nil, err
		}
		if data != 0 {
			return C.GoBytes(unsafe.Pointer(C.CFDataGetBytePtr(data)), C.int(C.CFDataGetLength(data))), nil
		}
	}
	return nil, Errorf(CodeCapture, "ScreenCaptureKit could not capture display %d", d.Index)
}

// Capture 为区域放大、PNG 和旧系统保留原始像素（带鼠标指针）。
func Capture(d Display) (image.Image, error) {
	if err := CheckAgentDisplay(d); err != nil {
		return nil, err
	}
	dir, err := os.MkdirTemp("", "pac-screen-")
	if err != nil {
		return nil, Errorf(CodeCapture, "%v", err)
	}
	defer os.RemoveAll(dir)
	file := filepath.Join(dir, "shot.png")
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	rect := fmt.Sprintf("%.0f,%.0f,%.0f,%.0f", d.X, d.Y, d.Width, d.Height)
	var stderr bytes.Buffer
	cmd := exec.CommandContext(ctx, "/usr/sbin/screencapture", "-x", "-C", "-t", "png", "-R", rect, file)
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return nil, Errorf(CodeCapture, "screencapture failed: %s", firstLine(stderr.String(), err.Error()))
	}
	f, err := os.Open(file)
	if err != nil {
		return nil, Errorf(CodeCapture, "screencapture wrote no image: %s", firstLine(stderr.String(), err.Error()))
	}
	defer f.Close()
	img, err := png.Decode(f)
	if err != nil {
		return nil, Errorf(CodeCapture, "screencapture wrote an unreadable image: %v", err)
	}
	if err := CheckAgentDisplay(d); err != nil {
		return nil, err
	}
	return img, nil
}

func firstLine(text, fallback string) string {
	text = strings.TrimSpace(text)
	if text == "" {
		return fallback
	}
	line, _, _ := strings.Cut(text, "\n")
	return line
}

var flagBits = map[Modifier]uint64{
	ModShift:   uint64(C.kCGEventFlagMaskShift),
	ModControl: uint64(C.kCGEventFlagMaskControl),
	ModOption:  uint64(C.kCGEventFlagMaskAlternate),
	ModCommand: uint64(C.kCGEventFlagMaskCommand),
	ModFn:      uint64(C.kCGEventFlagMaskSecondaryFn),
}

var buttons = map[string]C.int{"": 0, "left": 0, "right": 1, "middle": 2}

// Post 发一个事件（wait 就是等）。
func Post(e Event) error {
	var flags uint64
	for _, m := range e.Modifiers {
		flags |= flagBits[m]
	}
	button := buttons[e.Button]
	ok := C.int(1)
	switch e.Kind {
	case "wait":
		time.Sleep(time.Duration(e.Ms) * time.Millisecond)
	case "mouse_move":
		ok = C.pac_mouse(0, 0, C.double(e.X), C.double(e.Y), 0, C.uint64_t(flags))
	case "mouse_down":
		ok = C.pac_mouse(1, button, C.double(e.X), C.double(e.Y), C.int(e.Click), C.uint64_t(flags))
	case "mouse_up":
		ok = C.pac_mouse(2, button, C.double(e.X), C.double(e.Y), C.int(e.Click), C.uint64_t(flags))
	case "mouse_drag":
		ok = C.pac_mouse(3, button, C.double(e.X), C.double(e.Y), 1, C.uint64_t(flags))
	case "scroll":
		precise := C.int(0)
		if e.Precise {
			precise = 1
		}
		C.pac_scroll(C.int(e.DY), C.int(e.DX), precise, C.uint64_t(flags))
	case "key_down":
		ok = C.pac_key(C.int(e.Code), 1, C.uint64_t(flags))
	case "key_up":
		ok = C.pac_key(C.int(e.Code), 0, C.uint64_t(flags))
	case "text":
		units := utf16.Encode([]rune(e.Text))
		if len(units) > 0 {
			ok = C.pac_text((*C.UniChar)(unsafe.Pointer(&units[0])), C.int(len(units)))
		}
	default:
		return Errorf(CodeInternal, "unknown event %q", e.Kind)
	}
	if ok == 0 {
		return Errorf(CodeInternal, "could not create a Mac input event")
	}
	return nil
}

// ReleaseAgentInput only ends a previously posted down. No move, chord or text.
func ReleaseAgentInput(e Event) error {
	if C.pac_agent_desktop_unlocked() == 0 {
		return Errorf(CodeDesktopUnavailable, "the active Mac desktop is unavailable")
	}
	if C.pac_post_ok() == 0 {
		return DeniedAccessibility()
	}
	if e.Kind == "key_up" {
		return Post(Event{Kind: "key_up", Code: e.Code})
	}
	button, ok := buttons[e.Button]
	if e.Kind != "mouse_up" || !ok || e.Button == "" {
		return Errorf(CodeInvalid, "expected a key or button release")
	}
	if C.pac_release_mouse(button) == 0 {
		return Errorf(CodeInternal, "could not create a Mac button release")
	}
	return nil
}

// Notify 在设备上弹一条系统通知（尽力而为：发不出去不算错）。
func Notify(title, body string) {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	exec.CommandContext(ctx, "/usr/bin/osascript",
		"-e", "on run argv", "-e", "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run",
		title, body).Run()
}
