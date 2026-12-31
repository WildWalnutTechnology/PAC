//go:build (!darwin || !cgo) && !windows

package screen

import (
	"context"
	"time"
)

// 通用的实时共享（share_polled.go）：按帧率用 Capture() 截图、缩放、用注册的 FrameEncoder 编码。
// 其他平台接上时只需要：
//   - Displays、Capture、Post（替换 screen_stub.go 里的桩）并让 Supported() 返回真；
//   - 在平台文件的 init() 里给 ShareConsentFunc（确认框）、ShareIndicatorFunc（状态条）、
//     NewSystemClipboard（剪贴板）赋值。

// ShareConsentFunc 在本机问用户。默认拒绝：这个平台还没有确认框。
var ShareConsentFunc = func(ctx context.Context, req ShareConsentRequest) (ShareConsentResult, error) {
	return ShareConsentResult{}, unsupported()
}

// ShareIndicatorFunc 显示共享状态条；用户点「停止共享」时调用 stop。默认什么都不显示。
var ShareIndicatorFunc = func(peer string, control bool, stop func()) ShareIndicator { return noIndicator{} }

// NewSystemClipboard 是这个平台的剪贴板。默认没有。
var NewSystemClipboard = func() (Clipboard, error) { return nil, unsupported() }

func ShareGraphicSession() bool { return false }

// ShareCodecs 是注册过 FrameEncoder 的编码，按偏好排序。
func ShareCodecs() []VideoCodec { return registeredCodecs() }

func SystemClipboard() (Clipboard, error) { return NewSystemClipboard() }

func runShareSession(ctx context.Context, s ShareSession) error {
	return polledShare{consent: ShareConsentFunc, indicator: ShareIndicatorFunc, capture: Capture, now: time.Now}.run(ctx, s)
}

func notifyShareGrantRevoked(string) {}
