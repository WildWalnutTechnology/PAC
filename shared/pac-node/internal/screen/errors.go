package screen

import (
	"errors"
	"fmt"
)

// 出错时 `pac-node screen …` 在 stdout 上给一行 {"ok":false,"error":<code>,"message":…}，云电脑按 code 处理。
const (
	CodeUnsupported        = "unsupported"
	CodeOff                = "screen_control_off"
	CodeScreenRecording    = "screen_recording_denied"
	CodeAccessibility      = "accessibility_denied"
	CodeInvalid            = "invalid_argument"
	CodeNoDisplay          = "display_not_found"
	CodeCapture            = "capture_failed"
	CodeBlank              = "screen_blank"
	CodeSnapshotRequired   = "snapshot_required"
	CodeScreenBusy         = "screen_busy"
	CodePartialInput       = "partial_input"
	CodeDesktopUnavailable = "desktop_unavailable"
	CodeInternal           = "internal_error"
	// CodeUserActive 表示本机有人在用键鼠，本批尚未发送输入。
	CodeUserActive = "user_active"
	// CodeClipboardConcealed：剪贴板的内容标了隐藏或瞬时（密码管理器写的），不外发。
	CodeClipboardConcealed = "clipboard_concealed"
	// CodeShareBusy 表示本机已有屏幕共享请求或会话，未请求抢占时直接拒绝。
	CodeShareBusy = "share_busy"
	// CodeShareReplaced 表示当前屏幕共享会话已被另一台已授权设备或窗口接管。
	CodeShareReplaced = "share_replaced"
	// CodeShareTakeoverDenied 表示请求抢占的控制端未通过免确认或已记住授权核验。
	CodeShareTakeoverDenied = "share_takeover_denied"
)

var (
	ErrShareReplaced       = Errorf(CodeShareReplaced, "屏幕共享已被其他设备或窗口接管。")
	ErrShareTakeoverDenied = Errorf(CodeShareTakeoverDenied, "当前控制端未获免确认授权，无法接管屏幕共享。")
)

type Error struct {
	Code    string
	Message string
	// A Windows mouse button transition can succeed before a later modifier
	// release in the same SendInput packet fails. Never post that transition twice.
	ButtonPosted bool `json:"-"`
	// The operator may need to release a key or mouse button on the device.
	ReleaseIncomplete bool `json:"releaseIncomplete,omitempty"`
	// For partial_input: the code of what interrupted the batch, and how many
	// actions were finished by then. The one after them may have begun.
	Reason    string
	Completed int
}

func (e *Error) Error() string { return e.Message }

func Errorf(code, format string, args ...any) *Error {
	return &Error{Code: code, Message: fmt.Sprintf(format, args...)}
}

func PartialInput(reason, releaseFailure string) *Error {
	err := Errorf(CodePartialInput, "input interrupted (%s); verify the screen before proceeding", reason)
	if releaseFailure != "" {
		err = Errorf(CodePartialInput, "input interrupted (%s); could not safely release all keys or buttons (%s). Check this device before proceeding", reason, releaseFailure)
		err.ReleaseIncomplete = true
	}
	err.Reason = reason
	return err
}

// CodeOf 是错误的 code；不是这个包的错误时是 internal_error。
func CodeOf(err error) string {
	var e *Error
	if errors.As(err, &e) {
		return e.Code
	}
	return CodeInternal
}
