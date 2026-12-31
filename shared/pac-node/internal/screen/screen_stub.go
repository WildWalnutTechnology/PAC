//go:build !windows && !(darwin && cgo)

package screen

import (
	"image"
	"runtime"
	"time"
)

func Supported() bool { return false }

func unsupported() *Error {
	if runtime.GOOS == "darwin" {
		return Errorf(CodeUnsupported, "this pac-node was built without screen support (CGO_ENABLED=0); rebuild it with cgo")
	}
	return Errorf(CodeUnsupported, "screen control is not supported on this platform (%s)", runtime.GOOS)
}

func Displays() ([]Display, error)               { return nil, unsupported() }
func Check() Permissions                         { return Permissions{} }
func CheckAgentDisplay(Display) error            { return unsupported() }
func CheckAgentInputDisplay(Display, bool) error { return unsupported() }
func Capture(Display) (image.Image, error)       { return nil, unsupported() }
func CaptureJPEG(Display, Space) ([]byte, error) { return nil, nil }
func Post(Event) error                           { return unsupported() }
func ReleaseAgentInput(Event) error              { return unsupported() }
func Notify(string, string)                      {}
func ListWindows() ([]Window, error)             { return nil, unsupported() }
func FocusWindow(Window) (bool, error)           { return false, unsupported() }
func SinceUserInput() (time.Duration, error)     { return 0, unsupported() }

// CountInput and CaptureThumbnail exist only on macOS.
var (
	CountInput       func() InputCounts
	CaptureThumbnail func(Display) (Thumbnail, error)
)

// SystemCursor 在没有实现的系统上返回 nil：会话把它当「不同步光标形状」。
func SystemCursor() (CursorSource, error) { return nil, nil }

func NewHostMute() HostMute               { return nil }
func NewVirtualDisplays() VirtualDisplays { return nil }
func LockScreen() error                   { return unsupported() }
func LockAvailable() bool                 { return false }
