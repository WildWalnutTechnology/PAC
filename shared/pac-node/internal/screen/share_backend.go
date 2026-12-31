package screen

import (
	"context"
	"errors"
	"image"
	"slices"
	"sync"
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/screen/wire"
)

// 实时共享的平台接口。会话协议（internal/remotescreen）只和这里的类型打交道；每个平台提供一个
// ShareBackend：macOS 是 ScreenCaptureKit 加 AppKit 确认框（share_darwin.go），其他平台是
// share_generic.go 里基于 Capture() 定时截图的实现，平台只需要补上确认框和状态条（ShareConsentFunc、
// ShareIndicatorFunc）、剪贴板（NewSystemClipboard）以及 Displays/Capture/Post。

// VideoCodec 是视频帧 payload 里的 codec 字节。
type VideoCodec uint8

const (
	CodecJPEG VideoCodec = 0
	CodecH264 VideoCodec = 1
)

func (c VideoCodec) String() string {
	switch c {
	case CodecJPEG:
		return "jpeg"
	case CodecH264:
		return "h264"
	}
	return "unknown"
}

// ParseCodec 认 `--codec` 和 settings 里的编码名。
func ParseCodec(s string) (VideoCodec, bool) {
	switch s {
	case "jpeg":
		return CodecJPEG, true
	case "h264":
		return CodecH264, true
	}
	return 0, false
}

// CodecNames 把编码列表写成 `screen info` 里 share.codecs 的样子。
func CodecNames(codecs []VideoCodec) []string {
	out := make([]string, 0, len(codecs))
	for _, c := range codecs {
		out = append(out, c.String())
	}
	return out
}

// VideoFailure binds asynchronous driver errors to the format that failed.
// The next configuration may already be in transit when the driver fails.
type VideoFailure struct {
	Config StreamConfig
	Cause  error
}

func (f *VideoFailure) Error() string { return f.Cause.Error() }
func (f *VideoFailure) Unwrap() error { return f.Cause }

// StreamConfig 是共享画面此刻该怎么采、怎么编。会话每次改动都发一份完整的新配置。
type StreamConfig struct {
	// Seq 在需要新 stream 时加一。同一档内仅调整 H.264 码率仍沿用原序号和参考帧。
	Seq     uint64
	Display Display
	// Window 不为 0 时只采这一个窗口（CGWindowID），Display 是窗口在全局坐标里的矩形。
	Window uint32
	// Width、Height 是编码后的帧大小；都是 0 时由平台按协议 1 的老规矩（主显示器的点、长边 1440）定。
	Width, Height int
	FPS           int
	Codec         VideoCodec
	// HEVC：Codec 是 H264 时改用 HEVC 编码。采集、流控和关键帧规则完全相同，只有码流格式不同。
	HEVC bool
	// AV1 uses the same low-latency picture channel as H.264, with in-band sequence headers.
	AV1 bool
	// HDR uses 10-bit bi-planar capture and HEVC Main10 (BT.2020 PQ).
	HDR bool
	// HEVC444：HEVC 改用 8 位 4:4:4，彩色文字不发虚。此时 HEVC 也为真，采集改为 BGRA。
	HEVC444     bool
	JPEGQuality float64
	BitrateKbps int
	// IdleCreditMs：画面停顿后的下一帧最多能用多少毫秒的码率。0 或不足一帧时按一帧算。
	// 只影响码率控制，改它不重启采集或编码器，也不换 Seq。
	IdleCreditMs int
	// AudioID is zero while muted. A fresh ID fences each opt-in from delayed samples.
	AudioID uint64
	// MicrophoneID identifies the independently approved controller-to-host output.
	MicrophoneID uint64
	// MaxBytes 是一帧编码后最多多少字节，超过的帧丢掉。
	MaxBytes int
	// Control 是本机状态条该显示「可使用键盘和鼠标」还是「仅查看」。
	Control bool
	// Privacy：控制端要求遮住本机屏幕。只有本机允许过这个控制端时平台才照做。
	Privacy bool
	// ShowsCursor 是采集画面要不要带上本机光标。控制模式且光标形状由 cursor 消息同步时为否，
	// 控制端画自己的光标；查看模式和旧协议照旧带上。
	ShowsCursor bool
	// Keyframe 每次控制端请求关键帧时加一。
	Keyframe uint64
}

// Frame 是编好的一帧。
type Frame struct {
	Seq           uint64
	Codec         VideoCodec
	Key           bool
	Width, Height int
	CaptureMs     int64 // Unix 毫秒
	EncodeMs      float64
	Data          []byte
}

const MicrophonePacketBytes = wire.MicrophoneBytes // PCM16 mono, 24 kHz, 20 ms

// MicrophonePacket is a single 20 ms sample from the controller. Timestamp
// locally so an occupied main queue cannot replay delayed audio on resume.
type MicrophonePacket struct {
	ID  uint64
	At  time.Time
	PCM []byte
}

// PlaybackBudget is shared by the Go and native queues, not reset at handoff.
func (p MicrophonePacket) PlaybackBudget(now time.Time) time.Duration {
	age := now.Sub(p.At)
	if p.ID == 0 || len(p.PCM) != MicrophonePacketBytes || age < 0 || age >= 60*time.Millisecond {
		return 0
	}
	return 60*time.Millisecond - age
}

// ShareSession 是交给平台的一次共享。回调不能阻塞。
type ShareSession struct {
	Peer     string
	Control  bool // 请求的是控制（确认框里给不给「允许查看和控制」）
	Identity ShareIdentity
	Config   StreamConfig
	// Changes 送来之后的新配置（每次都是完整的）；可以是 nil。
	Changes <-chan StreamConfig
	// Ready 在本机同意（或控制端已被信任）且第一帧编好时调用一次，参数是最终是否允许控制。
	Ready func(control bool)
	Frame func(Frame)
	// AudioPermission can grant once before Ready. After that it can only revoke.
	AudioPermission func(bool)
	// Audio carries mono, signed 16-bit little-endian PCM at 24 kHz for Config.AudioID.
	Audio func(id uint64, pcm []byte)
	// Direct control only. The host chooses its own output before Ready.
	MicrophonePermission func(bool)
	Microphone           <-chan MicrophonePacket
	// PrivacyPermission 在 Ready 之前最多授予一次「远程开关隐私屏」，之后只能撤销。
	PrivacyPermission func(bool)
	// PrivacyState 报告遮挡实际开没开；没开成时带原因。
	PrivacyState func(on bool, reason string)
	// RemoteEscape 说刚才的 Esc 是不是控制端按的：本机按住 Esc 会停止带隐私屏的共享。
	RemoteEscape func() bool
	// Busy 为真时会话暂时发不出新的一帧（上一帧还没写出去）。有参考帧的编码（H.264）此时应跳过这张画面、
	// 不送进编码器：编了也会被丢，丢掉增量帧又要补关键帧。画面静止后由平台补发最后一张。可以是 nil。
	Busy func() bool
	// RefineBusy 只在补发静止画面时检查，给按键、指针等带来的新画面留位置。
	// 未设置时沿用 Busy。
	RefineBusy func() bool
	// CodecFailed：这种编码在共享途中不能再用，平台已停止出帧，等会话换另一种编码的配置。
	// 可以是 nil，此时平台直接结束共享。
	CodecFailed func(VideoCodec, error)
	// Skipped 在编码器来不及、一张新画面因此没采成时调用。因 Busy 跳过的不算。可以是 nil。
	Skipped func()
	// Stop 在本机停止共享或会话结束时调用（可能多次，调用方自己去重）。
	Stop func()
}

// Blocked 在编码前检查；refining 只用于已发送过的静止画面。
func (s *ShareSession) Blocked(refining bool) bool {
	busy := s.Busy
	if refining && s.RefineBusy != nil {
		busy = s.RefineBusy
	}
	return busy != nil && busy()
}

// ShareBackend 跑一次共享：先确认（已信任时跳过），再按配置采集、编码，直到 ctx 结束或本机停止。
type ShareBackend interface {
	RunShare(ctx context.Context, s ShareSession) error
}

// ShareBackendFunc 让普通函数当 ShareBackend 用。
type ShareBackendFunc func(context.Context, ShareSession) error

func (f ShareBackendFunc) RunShare(ctx context.Context, s ShareSession) error { return f(ctx, s) }

// DefaultShareBackend 是这个平台的实现。
var DefaultShareBackend ShareBackend = ShareBackendFunc(runShareSession)

// ShareConsentRequest 是本机确认框要显示的内容（通用实现用；macOS 的确认框在 share_darwin.m 里）。
type ShareConsentRequest struct {
	Peer          string
	OffersControl bool
	Display       Display
	// Bound：控制端身份已验证，可以提供「记住此控制端的所选权限」（默认勾上）。
	Bound bool
	// StoreUnavailable：控制端想被记住，但这台设备存不了授权，本次只能逐次确认。
	StoreUnavailable bool
}

// ShareConsentResult 是本机用户的选择。拒绝时返回错误。
type ShareConsentResult struct {
	Control  bool
	Remember bool
	sound    soundMode // Local-only choice, never persisted in a remembered grant.
}

// ShareIndicator 是共享期间一直显示的状态条，带「停止共享」。
type ShareIndicator interface {
	Update(control bool)
	Close()
}

// FrameEncoder 把一张截图编成一帧（通用实现用；macOS 在原生代码里编）。新的编码（例如 H.264）
// 用 RegisterFrameEncoder 接进来。
type FrameEncoder interface {
	Encode(img *image.RGBA, cfg StreamConfig) (data []byte, key bool, err error)
	Close()
}

var (
	encoderMu sync.Mutex
	encoders  = map[VideoCodec]func() FrameEncoder{CodecJPEG: func() FrameEncoder { return &jpegEncoder{} }}
)

// RegisterFrameEncoder 加一种编码。
func RegisterFrameEncoder(c VideoCodec, factory func() FrameEncoder) {
	encoderMu.Lock()
	defer encoderMu.Unlock()
	encoders[c] = factory
}

// NewFrameEncoder 取一种已注册的编码。
func NewFrameEncoder(c VideoCodec) (FrameEncoder, error) {
	encoderMu.Lock()
	defer encoderMu.Unlock()
	f, ok := encoders[c]
	if !ok {
		return nil, Errorf(CodeUnsupported, "codec %s is not available on this device", c)
	}
	return f(), nil
}

// registeredCodecs 按偏好排序：H.264 在前，JPEG 兜底。
func registeredCodecs() []VideoCodec {
	encoderMu.Lock()
	defer encoderMu.Unlock()
	var out []VideoCodec
	for c := range encoders {
		out = append(out, c)
	}
	slices.SortFunc(out, func(a, b VideoCodec) int { return int(b) - int(a) })
	return out
}

// ErrShareRefused 是本机拒绝共享。
var ErrShareRefused = errors.New("这台设备已拒绝屏幕共享。")

// LegacyShareConfig 是协议 1 的固定参数：主显示器、长边 1440（按点）、15 帧、JPEG 0.62、单帧 2 MB。
// 协议 1 没有光标消息：画面照旧带上本机光标。
func LegacyShareConfig() StreamConfig {
	return StreamConfig{FPS: 15, Codec: CodecJPEG, JPEGQuality: 0.62, MaxBytes: 2 << 20, ShowsCursor: true}
}

// RunBoundShare 是协议 1 的入口：主显示器，固定参数，回调只拿 JPEG 字节。
func RunBoundShare(ctx context.Context, peer string, control bool, identity ShareIdentity, onReady func(bool), onFrame func([]byte), onStop func()) error {
	cfg := LegacyShareConfig()
	cfg.Control = control
	if displays, err := Displays(); err == nil && len(displays) > 0 && displays[0].Main {
		cfg.Display = displays[0]
	}
	return DefaultShareBackend.RunShare(ctx, ShareSession{
		Peer: peer, Control: control, Identity: identity, Config: cfg,
		Ready: onReady, Frame: func(f Frame) { onFrame(f.Data) }, Stop: onStop,
	})
}

// RunShare 是不带控制端身份的协议 1 共享。
func RunShare(ctx context.Context, peer string, control bool, onReady func(bool), onFrame func([]byte), onStop func()) error {
	return RunBoundShare(ctx, peer, control, ShareIdentity{}, onReady, onFrame, onStop)
}

type noIndicator struct{}

func (noIndicator) Update(bool) {}
func (noIndicator) Close()      {}
