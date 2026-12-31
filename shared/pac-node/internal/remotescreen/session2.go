package remotescreen

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/wuzihuang/pac/pac-node/internal/folderdrive"
	"github.com/wuzihuang/pac/pac-node/internal/screen"
)

// 协议 2（pac-node/docs/screen-protocol-v2.md）：标准输入输出上是长度前缀的帧，控制消息是 JSON，
// 视频是二进制。会话中可以换档位、换显示器、开关剪贴板、从控制降到查看，都不重新确认。

// Options 是 `screen share --protocol 2` 的启动参数。
type Options struct {
	Peer     string
	Control  bool
	Display  int
	Quality  screen.Quality
	Codec    screen.VideoCodec
	Viewport screen.Viewport
	// AutoCeiling 是「自动」档最高能升到的档位；空值不封顶。画面经云电脑中转时设成 high。
	AutoCeiling     screen.Quality
	Direct          bool          // 设备间直连，画面不经云电脑
	InitialFrameAck bool          // direct_hello can opt into paint feedback before the first frame
	ProofRTT        time.Duration // challenge to proof only, excludes the owner's consent
	HighFPS         bool          // direct connections only, always off at startup
	Microphone      bool          // direct control may request a local output grant
	// Window 不为 0 时只共享这个窗口（`screen windows` 的 id），不能换屏。
	Window uint32
	// InheritedLock: the session this one replaced had promised to lock the device at the end.
	InheritedLock bool
}

// System2 是协议 2 会话用到的本机能力；测试里换成替身。
type System2 struct {
	// ExternalH264 is supplied locally only after both ends agree on a separate
	// video transport. The existing channel still owns consent and control.
	ExternalH264 *H264Transport
	Mount        folderdrive.Mount // Native read-only mapping for authenticated full-screen control.
	SideView     func() bool       // Publish a companion view lease only after local authorization.
	JPEG444      func() bool       // Successful local encoder probe on a direct connection.
	AV1          func() bool
	HDR          func() bool
	HighFPS      func() bool // Where needed, require a separate encoder probe before offering high frame rates.
	HEVC         func() bool // 本机硬件编码器能把 H.264 通道改编成 HEVC。
	HEVC444      func() bool // 本机硬件编码器能编 HEVC 4:4:4，只在直连时探测。
	// Share 跑平台的共享（确认框、采集、编码），见 screen.ShareBackend。
	Share    func(context.Context, screen.ShareSession) error
	Displays func() ([]screen.Display, error)
	// Window 读一个窗口此刻的位置；窗口没了时返回错误。只在共享单个窗口时用。
	Window func(id uint32) (screen.Window, error)
	// Raise 在按下鼠标前把共享的窗口提到最前，点击才落在它身上。可以为 nil。
	Raise func(screen.Window) error
	// WindowInterval 是查窗口位置的间隔，测试用；0 是默认值。
	WindowInterval time.Duration
	Post           func(screen.Event) error
	// Clipboard 为 nil 时不同步剪贴板。
	Clipboard screen.Clipboard
	// Cursor 为 nil 时不同步光标形状：画面里照旧带上本机光标。
	Cursor screen.CursorSource
	// PreciseScroll 表示 Post 接受按像素的滚动（Event.Precise）。
	PreciseScroll bool
	// Mute、Lock、Virtual 为 nil 时不向控制端提供静音、结束后锁屏、虚拟屏。
	Mute screen.HostMute
	Lock func() error
	// HandOffLock leaves the lock at the end to the session replacing this one.
	// If it is nil or fails, a replaced session locks the device itself.
	HandOffLock func() error
	Unlock      *screen.DesktopUnlock // Bound to an authenticated, direct, full-screen controller.
	Virtual     screen.VirtualDisplays
	// ClipboardDir 是控制端粘贴过来的文件暂存的目录；空值时不提供文件剪贴板。
	ClipboardDir string
	// Codecs 是这台设备能编的格式。
	Codecs  []screen.VideoCodec
	OnReady func(mode string)
	// Record 写一行活动记录（不含任何内容，只有方向、字数这类）。
	Record func(string)
	// 测试用；0 是默认值。
	ClipboardInterval time.Duration
	CursorInterval    time.Duration
	StatsInterval     time.Duration
}

const (
	clipboardInterval = 500 * time.Millisecond
	cursorInterval    = 50 * time.Millisecond
	statsInterval     = time.Second
	windowInterval    = 300 * time.Millisecond
	raiseInterval     = time.Second
	idleStatsTicks    = 5 // 空闲时仍逐秒统计，每五次报告一次
	controlQueue      = 256
	// videoQueue：JPEG 只留最新的一帧；H.264 的帧必须按顺序全发，编码器里在途的几帧在这里排队。
	videoQueue     = 4
	jpegWindowSize = 2
	// 绘制确认窗口按正常帧率和往返时间估算。带宽骤降时，旧帧的实际排队时间会更长。
	frameAckSlack     = 60 * time.Millisecond
	frameAckMaxWindow = 24
	paintSlack        = 75 * time.Millisecond
	roomReplyAge      = 200 * time.Millisecond // 最早未确认的画面超过它，不再为抢先输入借位。
	autoFrameMs       = 1000.0 / 60
	// rttSamples 是估最小往返用的最近几次 stats。
	rttSamples = 10
	// 停顿后的第一帧最多用这么多时间的码率（screen.StreamConfig.IdleCreditMs）。
	// 帧越大，首帧越清晰，但占用线路也越久：只有短往返的直连给足。
	idleCreditMs       = 50
	directIdleCreditMs = 100
	directRTTMs        = 40
	// maxCursorPNG 是 cursor 消息里 base64 PNG 最多多少字符（48 KiB）。
	maxCursorPNG = 48 << 10
)

func errorPayload2(err error) []byte {
	msg := map[string]string{"type": "error", "message": err.Error()}
	if code := errorCode(err); code != "" {
		msg["code"] = code
	}
	data, _ := json.Marshal(msg)
	return data
}

// WriteError2 在协议 2 下报错：一个 error 控制帧。
func WriteError2(out io.Writer, err error) {
	_ = WriteFrame(out, FrameControl, errorPayload2(err))
}

func isJSONObject(p []byte) bool {
	s := strings.TrimLeft(string(p), " \t\r\n")
	return strings.HasPrefix(s, "{")
}

// control2 是控制端发来的一条控制消息（input 的字段另按协议 1 的 message 解）。
type control2 struct {
	InputV1    bool            `json:"inputV1"`
	Type       string          `json:"type"`
	T          json.RawMessage `json:"t"`
	Quality    *string         `json:"quality"`
	Display    *float64        `json:"display"`
	Codec      *string         `json:"codec"`
	Clipboard  *bool           `json:"clipboard"`
	Audio      *bool           `json:"audio"`
	Microphone *bool           `json:"microphone"`
	Mode       *string         `json:"mode"`
	FPS        *float64        `json:"fps"`
	Dropped    *float64        `json:"dropped"`
	DecodeMs   *float64        `json:"decodeMs"`
	RTTMs      *float64        `json:"rttMs"`
	JPEG444    *bool           `json:"jpeg444"`
	JPEGAck    bool            `json:"jpegAck"`
	FrameAck   bool            `json:"frameAck"`
	Seq        *uint64         `json:"seq"`
	Viewport   *viewport2      `json:"viewport"`
	Limits     json.RawMessage `json:"limits"`

	AV1              *bool    `json:"av1"`
	HDR              *bool    `json:"hdr"`
	HEVC             *bool    `json:"hevc"`
	HEVC444          *bool    `json:"hevc444"`
	Privacy          *bool    `json:"privacy"`
	MuteHost         *bool    `json:"muteHost"`
	LockOnEnd        *bool    `json:"lockOnEnd"`
	ClipboardImage   *bool    `json:"clipboardImage"`
	ClipboardFiles   *bool    `json:"clipboardFiles"`
	ClipboardFolders *bool    `json:"clipboardFolders"`
	Batch            uint32   `json:"batch"`
	Offer            uint32   `json:"offer"`
	Share            uint32   `json:"share"`
	Request          uint32   `json:"request"`
	Payload          string   `json:"payload"`
	Archive          bool     `json:"archive"`
	Paths            []string `json:"paths"`
	Action           string   `json:"action"`
	Width            *float64 `json:"width"`
	Height           *float64 `json:"height"`
	ID               *float64 `json:"id"`
}

// Each settings.limits replaces all three ceilings. Distinguish zero (reset) from a missing field.
func parseLimits(data json.RawMessage) (screen.StreamLimits, bool) {
	var v struct {
		MaxEdge     *int `json:"maxEdge"`
		FPS         *int `json:"fps"`
		BitrateKbps *int `json:"bitrateKbps"`
	}
	if json.Unmarshal(data, &v) != nil || v.MaxEdge == nil || v.FPS == nil || v.BitrateKbps == nil {
		return screen.StreamLimits{}, false
	}
	limits := screen.StreamLimits{MaxEdge: *v.MaxEdge, FPS: *v.FPS, BitrateKbps: *v.BitrateKbps}
	return limits, limits.Valid()
}

// viewport2 是控制端显示画面的区域，设备像素（CSS 像素乘 devicePixelRatio）。
type viewport2 struct {
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
}

const maxViewport = screen.MaxViewportEdge

type shareDisplay struct {
	Index  int  `json:"index"`
	Width  int  `json:"width"`
	Height int  `json:"height"`
	Main   bool `json:"main"`
	// Virtual：本次会话加的虚拟屏，控制端可以删除它。
	Virtual bool `json:"virtual,omitempty"`
}

// ShareDisplays 是 ready 和 `screen info` 里 share.displays 的样子：宽高是像素。
func ShareDisplays(displays []screen.Display) []shareDisplay {
	out := make([]shareDisplay, 0, len(displays))
	for _, d := range displays {
		w, h := pixelSize(d)
		out = append(out, shareDisplay{Index: d.Index, Width: w, Height: h, Main: d.Main})
	}
	return out
}

func pixelSize(d screen.Display) (int, int) {
	if d.PixelWidth > 0 && d.PixelHeight > 0 {
		return d.PixelWidth, d.PixelHeight
	}
	return int(d.Width), int(d.Height)
}

// codecString 是 stream 消息里给 WebCodecs 的编码串。H.264 按关键帧里 SPS 的 profile、约束和 level
// 写成 avc1.PPCCLL，读不到 SPS 时用契约里的默认值。
func codecString(c screen.VideoCodec, hevc bool, data []byte) string {
	if c == screen.CodecH264 && hevc {
		return screen.HEVCCodecString(data)
	}
	if c == screen.CodecJPEG {
		return "jpeg"
	}
	if c == screen.CodecH264 {
		if sps := h264SPS(data); len(sps) >= 4 {
			return fmt.Sprintf("avc1.%02x%02x%02x", sps[1], sps[2], sps[3])
		}
		return "avc1.640028"
	}
	return c.String()
}

// h264SPS 找 Annex B 数据里的第一个 SPS NAL（含 NAL 头）。
func h264SPS(data []byte) []byte {
	for i := 0; i+3 < len(data); i++ {
		if data[i] != 0 || data[i+1] != 0 || data[i+2] != 1 {
			continue
		}
		start := i + 3
		if data[start]&0x1f != 7 {
			continue
		}
		end := len(data)
		for j := start; j+2 < len(data); j++ {
			if data[j] == 0 && data[j+1] == 0 && (data[j+2] == 1 || (data[j+2] == 0 && j+3 < len(data) && data[j+3] == 1)) {
				end = j
				break
			}
		}
		return data[start:end]
	}
	return nil
}

// streamInfo 是发给平台的一份配置，和它对应的档位名（「自动」时是当时所在的档）。
type queuedVideo struct {
	frame  screen.Frame
	stream []byte
	disp   *screen.Display
}

type streamInfo struct {
	cfg  screen.StreamConfig
	tier screen.Quality
}

type outgoingControl struct {
	data         []byte
	startJPEGAck bool
}

type session2 struct {
	sys       System2
	opts      Options
	ctx       context.Context
	cancel    context.CancelCauseFunc
	videoKbps int

	ctrl    chan outgoingControl
	video   chan queuedVideo
	clip    chan []byte
	audio   chan audioPacket
	changes chan screen.StreamConfig

	sentFrames   atomic.Int64
	sentBytes    atomic.Int64
	blockedAt    atomic.Int64
	blockedNanos atomic.Int64
	busyAt       atomic.Int64 // 最近一次受阻的时刻
	burstUntil   atomic.Int64 // 停顿后的大帧按目标码率发完并确认的时刻，此前受阻不算拥塞

	// Count frames dispatched and acknowledged after jpeg_ack_start or frame_ack_start.
	jpegSent    atomic.Uint64
	jpegAcked   atomic.Uint64
	jpegAckWake chan struct{}
	// ackOn：写出过 jpeg_ack_start 或 frame_ack_start，此后按确认窗口发视频。ackWindow 是窗口帧数。
	ackOn      atomic.Bool
	ackWindow  atomic.Int64
	autoWindow atomic.Bool // 采集线程读取当前画质模式，设置可在首个确认前改变
	// 在途帧数不超过窗口上限，同一槽位只会在确认后复用。
	sentAt        [frameAckMaxWindow]atomic.Int64
	firstBytes    atomic.Int64
	inputFrame    atomic.Uint64 // 为按键或点击放行的帧序号。确认这帧之前不再借位。
	maxPaintDelay atomic.Int64
	encodeSkips   atomic.Int64 // 编码器来不及而没采成的画面
	// 已写出的视频总字节，以及每帧写出时的总数和尚未确认的字节，用来从确认时间算带宽。
	videoBytes  atomic.Int64
	ackedBytes  atomic.Int64
	totalAt     [frameAckMaxWindow]atomic.Int64
	flightAt    [frameAckMaxWindow]atomic.Int64
	paintBudget atomic.Int64 // 自动档高码率时，最早未确认帧可等待的纳秒数
	jpegBudget  atomic.Int64 // JPEG 独立限时，固定画质也不能用排队后的 RTT 无限加深队列

	mu               sync.Mutex
	lastPress        time.Time     // 最近一次实际投递的按键或点击
	rtts             []float64     // 最近几次控制端报的往返毫秒
	baseRTT          float64       // 本次会话最小往返毫秒，恢复画质时的参考
	pathFloorMs      float64       // 换网后，平滑 RTT 追上绘制确认前的临时估计
	blockedPaint     time.Duration // 上一统计周期因窗口受阻时的最大绘制确认耗时
	tightWindow      bool          // 绘制稳定，确认窗口只需额外留一帧
	fastStart        bool          // 自动档还没按显示区域定起步尺寸
	probeTo          uint64        // 直接升档后，到这一帧为止逐帧核对确认时间
	slowPaints       int           // 核对期间连续来得太慢的确认
	lineKbps         float64       // 最近一张够大的画面测出的线路码率，不随 stream 清零。0 是还没测过
	paintKbps        float64       // 当前 stream 的确认说明的可用码率，测不出排队时是正无穷，0 是还没有
	encodeLate       bool          // 上一统计周期编码器来不及
	oldFrames        uint64        // 上次降低码率时已发出的帧数
	active           bool
	waitingForVideo  bool
	videoRenewAck    chan struct{}
	inputRoom        *H264Transport
	stopped          bool
	canControl       bool
	downgraded       bool
	unlockUntil      time.Time
	unlockUsed       bool
	jpegAckRequested bool
	earlyFrameAt     time.Time     // ready sent after consent, awaiting the first settings.frameAck
	startupRTT       time.Duration // control round trip, validated against the second paint
	startupLimited   bool
	input            inputState
	inputRace        inputRace
	displays         []screen.Display
	display          screen.Display
	window           screen.Window // 共享单个窗口时它最近的位置
	raisedAt         time.Time
	windowGone       bool // 最近一次读不到共享的窗口
	quality          screen.Quality
	limits           screen.StreamLimits
	highFPSCapable   bool
	highFPS          highFPSWindow
	highFPSBadRun    int
	highFPSKeep90    bool
	jpeg444Capable   bool
	jpeg444Limited   bool
	jpeg444          *jpeg444Mode
	hdrCapable       bool
	hdr              bool
	av1Capable       bool
	av1              bool
	hevcCapable      bool
	hevc             bool
	hevc444Capable   bool
	hevc444          hevc444Mode
	privacy          privacyState
	escapeUntil      atomic.Int64 // 控制端按 Esc 影响本机按键状态的截止时刻
	auto             *screen.AutoQuality
	codec            screen.VideoCodec
	clipOn           bool
	audioAllowed     bool
	mic              microphoneState
	audioEpoch       atomic.Uint64 // odd while sending; stale packets never survive a mute
	// clipEpoch 每次剪贴板同步从关变开时加一：开关在一次轮询之内来回切，也要重新取基线。
	clipEpoch uint64
	// viewW、viewH 是控制端报的显示区域（设备像素），0 是没报：编码尺寸不超过它。
	viewW, viewH int
	// h264Failed：设备的硬件编码在共享途中坏了，本次会话不再用 H.264。
	h264Failed bool
	// h264Broken：丢过一个 H.264 帧，之后的增量帧都解不了，等下一个关键帧。
	h264Broken bool
	cfg        screen.StreamConfig
	history    map[uint64]streamInfo
	announced  bool
	shown      screen.Frame // 最近一次 stream 消息对应的帧（只用 Seq、Codec、宽高）
	encodeSum  float64
	encodeN    int
	lastFrame  int64 // 上一帧的采集时刻，Unix 毫秒

	host  hostControls
	files clipboardFiles
	drive *driveSession

	clipMu    sync.Mutex
	clipCount int64
	clipSelf  int64
	clipLast  string
}

// Run2 跑一次协议 2 的共享会话，直到控制端停止、断开、超时，或本机停止。
func Run2(parent context.Context, stdin io.Reader, stdout io.Writer, opts Options, sys System2) error {
	var inputRoom *H264Transport
	if room := sys.ExternalH264; room != nil && room.InputOnly {
		// Detach the optional room from every media decision. Loss of this
		// room cannot change pacing, disable ACKs, or close the PAC stream.
		sys.ExternalH264 = nil
		if opts.Control && opts.Window == 0 && room.InputPackets != nil && len(room.Subscriber) > 0 {
			inputRoom = room
		}
	}
	if sys.ExternalH264 != nil {
		if sys.ExternalH264.Out == nil || opts.Codec != screen.CodecH264 || !slices.Contains(sys.Codecs, screen.CodecH264) {
			return errors.New("external video requires H.264")
		}
		sys.Codecs = []screen.VideoCodec{screen.CodecH264}
		sys.HEVC, sys.HEVC444, sys.AV1, sys.HDR = nil, nil, nil, nil
		opts.InitialFrameAck, opts.HighFPS = false, false
	}
	if sys.ClipboardInterval <= 0 {
		sys.ClipboardInterval = clipboardInterval
	}
	if sys.CursorInterval <= 0 {
		sys.CursorInterval = cursorInterval
	}
	if sys.StatsInterval <= 0 {
		sys.StatsInterval = statsInterval
	}
	if sys.WindowInterval <= 0 {
		sys.WindowInterval = windowInterval
	}
	if sys.Record == nil {
		sys.Record = func(string) {}
	}
	s := &session2{
		sys: sys, opts: opts, inputRoom: inputRoom,
		ctrl: make(chan outgoingControl, controlQueue), video: make(chan queuedVideo, videoQueue),
		jpegAckWake: make(chan struct{}, 1),
		clip:        make(chan []byte, 1), audio: make(chan audioPacket, 2), changes: make(chan screen.StreamConfig, 1),
		input: inputState{keys: make(map[string]key)}, history: map[uint64]streamInfo{},
		quality: opts.Quality, codec: opts.Codec, clipOn: true, clipSelf: -1,
		host: newHostControls(),
	}
	s.input.post = s.postInput
	s.host.inheritedLock = opts.InheritedLock
	if opts.Microphone && opts.Control {
		s.mic.packets = make(chan screen.MicrophonePacket, 2)
	}
	if err := s.prepare(); err != nil {
		if opts.InheritedLock && sys.Lock != nil {
			if lockErr := sys.Lock(); lockErr != nil {
				sys.Record("lock at the end failed")
			}
		}
		WriteError2(stdout, err)
		return err
	}
	ctx, cancel := context.WithCancelCause(parent)
	defer cancel(nil)
	s.ctx, s.cancel = ctx, cancel

	finished := make(chan error, 1)
	writerDone := make(chan struct{})
	go func() {
		defer close(writerDone)
		if err := s.write(stdout, finished); err != nil {
			cancel(err)
		}
	}()
	defer s.stop()

	lastSeen := time.NewTimer(peerTimeout)
	defer lastSeen.Stop()
	go func() {
		select {
		case <-ctx.Done():
		case <-lastSeen.C:
			cancel(errors.New("controller timed out"))
		}
	}()
	go s.read(stdin, lastSeen)
	if sys.ExternalH264 != nil && sys.ExternalH264.Feedback != nil {
		go s.videoFeedback(sys.ExternalH264.Feedback)
	}

	s.mu.Lock()
	initial := s.cfg
	s.mu.Unlock()
	share := screen.ShareSession{
		Peer: opts.Peer, Control: opts.Control, Config: initial, Changes: s.changes,
		Ready: s.onReady, Frame: s.onFrame, Stop: s.localStop,
		AudioPermission: s.onAudioPermission, Audio: s.onAudio,
		// 上一帧还在等写出时，平台不必再编：H.264 跳过的画面不进编码器，参考链不断。
		CodecFailed: s.onCodecFailed,
		Busy:        s.busy, RefineBusy: s.refineBusy, Skipped: func() { s.encodeSkips.Add(1) },
		PrivacyPermission: s.onPrivacyPermission, PrivacyState: s.onPrivacyState, RemoteEscape: s.remoteEscape,
	}
	if s.mic.packets != nil {
		share.Microphone = s.mic.packets
		share.MicrophonePermission = s.onMicrophonePermission
	}
	err := sys.Share(ctx, share)
	s.localStop()
	s.finishHost()
	if cause := context.Cause(ctx); cause != nil && !errors.Is(cause, context.Canceled) {
		err = cause
	}
	if errors.Is(err, context.Canceled) {
		err = nil
	}
	finished <- err
	// A dead peer may never drain stdout. Revocation and process exit must not
	// depend on it reading the last frame or an error.
	select {
	case <-writerDone:
	case <-time.After(500 * time.Millisecond):
	}
	return err
}

// prepare 检查启动参数，定下第一份配置。
func (s *session2) prepare() error {
	if v := s.opts.Viewport; v != (screen.Viewport{}) {
		if !v.Valid() {
			return errors.New("invalid initial viewport")
		}
		s.viewW, s.viewH = v.Width, v.Height
	}
	if _, ok := screen.ParseQuality(string(s.quality)); !ok {
		return fmt.Errorf("quality must be auto, smooth, balanced, high or original")
	}
	if !slices.Contains(s.sys.Codecs, s.codec) {
		return fmt.Errorf("codec %s is not available on this device", s.codec)
	}
	displays, err := s.sys.Displays()
	if err != nil {
		return err
	}
	var d screen.Display
	if s.opts.Window != 0 {
		if d, err = s.windowTarget(displays); err != nil {
			return err
		}
		displays = []screen.Display{d}
	} else if d, err = screen.PickDisplay(displays, s.opts.Display); err != nil {
		return err
	}
	if w, h := pixelSize(d); w < 1 || h < 1 {
		return errors.New("所选的显示器不可用。")
	}
	s.displays, s.display = displays, d
	if s.quality == screen.QualityAuto {
		s.startAuto()
	}
	s.push(s.nextConfig())
	return nil
}

func (s *session2) stop() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.stopped = true
	s.active = false
	s.audioEpoch.Store(0)
	s.mic.allowed = false
	s.input.reset()
	if s.cancel != nil {
		s.cancel(nil)
	}
}

func (s *session2) profile() screen.Profile {
	if s.auto != nil {
		return s.auto.Profile()
	}
	return screen.ProfileFor(s.quality)
}

func (s *session2) indicatorControl() bool {
	if s.active {
		return s.canControl
	}
	return s.opts.Control && !s.downgraded
}

// startAuto 开始自动档。往返很短的直连从显示区域的尺寸起步，其他线路从 balanced 起步。
func (s *session2) startAuto() {
	s.auto = screen.NewAutoQualityUpTo(s.opts.AutoCeiling)
	s.fastStart = s.shortPath()
	s.probeTo, s.slowPaints = 0, 0
}

// startProbe 在 mu 内调用：刚直接升了档，用随后一整窗的确认核对。
func (s *session2) startProbe() {
	s.probeTo, s.slowPaints = s.jpegSent.Load()+frameAckMaxWindow, 0
}

// nextConfig 按显示器、档位和编码算出配置。需要重新发布 stream 时 Seq 加一。
func (s *session2) nextConfig() screen.StreamConfig {
	pw, ph := pixelSize(s.display)
	if s.auto != nil {
		vw, vh := screen.FitViewport(pw, ph, s.viewW, s.viewH, s.codec)
		s.auto.SetLimits(s.limits)
		s.auto.LimitViewport(s.codec, max(vw, vh))
		// 不知道控制端能显示多大时不猜，免得白发看不到的像素。
		if s.fastStart && s.viewW > 0 && s.viewH > 0 {
			s.fastStart = false
			if s.auto.StartAtView() {
				s.startProbe()
			}
		}
	}
	p := s.limits.Apply(s.profile(), s.codec)
	if s.codec == screen.CodecH264 && s.limits.FPS > screen.H264FPS {
		p.FPS = s.limits.FPS
	}
	if s.jpeg444 != nil || s.jpeg444Limited {
		p.MaxEdge = min(p.MaxEdge, jpeg444Edge)
		p.FPS = min(p.FPS, jpeg444FPS)
	}
	if s.jpeg444 != nil {
		p.JPEGQuality = 1
	}
	full := s.hevc444.on && s.codec == screen.CodecH264
	if full || s.hdr || s.av1 {
		p.FPS = min(p.FPS, screen.H264FPS)
	}
	w, h := screen.FrameSize(pw, ph, p.MaxEdge)
	w, h = screen.FitViewport(w, h, s.viewW, s.viewH, s.codec)
	c := s.cfg
	c.Display, c.Width, c.Height, c.FPS = s.display, w, h, p.FPS
	c.Window = s.opts.Window
	c.Codec, c.JPEGQuality, c.BitrateKbps, c.MaxBytes = s.codec, p.JPEGQuality, p.BitrateKbps, MaxVideoData
	if s.videoKbps > 0 {
		c.BitrateKbps = min(c.BitrateKbps, s.videoKbps)
	}
	if video := s.sys.ExternalH264; video != nil && video.MaxBitrateKbps > 0 {
		c.BitrateKbps = min(c.BitrateKbps, video.MaxBitrateKbps)
	}
	if s.jpeg444 != nil {
		c.MaxBytes = jpeg444MaxBytes
	}
	c.IdleCreditMs = s.idleCredit(p)
	c.HDR = s.hdr && !full && s.codec == screen.CodecH264
	c.HEVC, c.HEVC444 = c.HDR || full || s.hevc && s.codec == screen.CodecH264, full
	c.AV1 = s.av1 && s.codec == screen.CodecH264 && !c.HEVC
	c.Privacy = s.privacy.wanted
	c.Control = s.indicatorControl()
	c.AudioID = s.audioID()
	c.MicrophoneID = s.microphoneID()
	// 控制且有光标同步时画面不带本机光标：控制端画自己的，形状由 cursor 消息同步。
	c.ShowsCursor = !(s.canControl && !s.downgraded && s.sys.Cursor != nil)
	old := s.cfg
	// 两种 H.264 编码器都可以原地调整码率。只换档位名或码率时无需打断引用链、等新的关键帧，
	// 当前档位随 device_stats 告诉控制端。
	qualityChanged := c.Codec == screen.CodecJPEG && c.JPEGQuality != old.JPEGQuality
	if c.Seq == 0 || c.Display.ID != old.Display.ID || c.Display.Index != old.Display.Index || c.Width != old.Width ||
		c.Height != old.Height || c.FPS != old.FPS || c.Codec != old.Codec || c.AV1 != old.AV1 || c.HDR != old.HDR || c.HEVC != old.HEVC || c.HEVC444 != old.HEVC444 || qualityChanged {
		c.Seq = old.Seq + 1
	}
	return c
}

// pathRTT 是线路往返的毫秒数。还没有统计时参考签名往返，都没有时是 0。
func (s *session2) pathRTT() float64 {
	if len(s.rtts) > 0 {
		return s.windowRTT()
	}
	return float64(s.opts.ProofRTT) / float64(time.Millisecond)
}

func (s *session2) shortPath() bool {
	rtt := s.pathRTT()
	return s.opts.Direct && rtt > 0 && rtt <= directRTTMs
}

// idleCredit 按线路决定停顿后第一帧可用的码率时间。没有绘制确认时看不出大帧到得多慢，不额外给。
func (s *session2) idleCredit(p screen.Profile) int {
	if s.codec != screen.CodecH264 || s.ackWindow.Load() == 0 {
		return 0
	}
	ms := idleCreditMs
	if s.shortPath() {
		ms = directIdleCreditMs
	}
	// 页面偶尔才变一次时，码率可以高于线路而不显得拥塞。按实测的线路折算，首帧占线的时间才不变长。
	// 至少留两帧，下一张画面仍大到能重新测量。
	if share := s.lineKbps / float64(max(1, p.BitrateKbps)); share > 0 && share < 1 {
		ms = min(ms, max(int(float64(ms)*share/10)*10, (2000+p.FPS-1)/max(1, p.FPS)))
	}
	return ms
}

// noteBurst 在 mu 内调用。停顿后的一帧可能用掉几帧的码率，发完之前采集受阻是正常的。
// 只免去按目标码率该花的时间加一次往返，线路更慢时超出的部分照常算拥塞。
func (s *session2) noteBurst(f screen.Frame) {
	idle := f.CaptureMs - max(s.lastFrame, s.busyAt.Load()/int64(time.Millisecond))
	s.lastFrame = f.CaptureMs
	if f.Key || s.cfg.FPS <= 0 || s.cfg.BitrateKbps <= 0 {
		return
	}
	wire := time.Duration(len(f.Data)) * 8 * time.Millisecond / time.Duration(s.cfg.BitrateKbps)
	credit := time.Duration(min(idle, int64(s.cfg.IdleCreditMs))) * time.Millisecond
	frame := time.Second / time.Duration(s.cfg.FPS)
	if credit < 2*frame || wire <= frame {
		return
	}
	allowed := min(wire, credit)
	if len(s.rtts) > 0 {
		allowed += time.Duration(s.windowRTT() * float64(time.Millisecond))
	}
	s.burstUntil.Store(time.Now().Add(allowed).UnixNano())
}

// push 把配置交给平台（只留最新的一份）。
func (s *session2) push(c screen.StreamConfig) {
	auto := s.auto != nil
	if s.autoWindow.Swap(auto) != auto || c.Codec != s.cfg.Codec {
		s.startupLimited = false
		s.tightWindow = false
		s.blockedPaint = 0
		s.pathFloorMs = 0
		s.paintBudget.Store(0)
		s.jpegBudget.Store(0)
		s.inputFrame.Store(0)
		if c == s.cfg && len(s.rtts) > 0 {
			s.updateWindow(c.FPS)
		}
	}
	if c == s.cfg {
		return
	}
	if c.Seq != s.cfg.Seq {
		s.highFPS, s.highFPSBadRun, s.highFPSKeep90 = highFPSWindow{}, 0, false
		s.paintKbps = 0
	}
	if c.BitrateKbps < s.cfg.BitrateKbps {
		s.oldFrames = s.jpegSent.Load()
	}
	s.cfg = c
	if len(s.rtts) > 0 {
		s.updateWindow(c.FPS)
	}
	if _, ok := s.history[c.Seq]; !ok {
		s.history[c.Seq] = streamInfo{c, s.profile().Quality}
		for seq := range s.history {
			if seq+8 < c.Seq {
				delete(s.history, seq)
			}
		}
	} else {
		s.history[c.Seq] = streamInfo{c, s.profile().Quality}
	}
	select {
	case <-s.changes:
	default:
	}
	s.changes <- c
}

// send 排一条控制消息。排不进去说明控制端早就不读了。
func (s *session2) send(v any) {
	data, err := json.Marshal(v)
	if err != nil {
		s.cancel(err)
		return
	}
	s.enqueueControl(outgoingControl{data: data})
}

func (s *session2) enqueueControl(m outgoingControl) {
	select {
	case s.ctrl <- m:
	default:
		s.cancel(errors.New("controller is not reading"))
	}
}

// 静止画面的补帧给下一张新画面留一个位置。握手初期两个补帧就能占满窗口。
// 窗口扩大后仍可按原来节奏补全细节，等待补帧不计入主动采集受阻。
func (s *session2) refineBusy() bool {
	return len(s.video) > 0 || (s.ackOn.Load() && s.windowBlocked(1))
}

// 短往返并不保证有足够带宽。手机自动档的大首帧尚未画出时，先不采第二帧，
// 让第一次操作产生的画面少排一次队。长往返保留流水线。只提示采集端，
// 不挡控制消息、已编码的帧或解码器请求的关键帧。
func (s *session2) awaitingFirstPaint() bool {
	if !s.opts.InitialFrameAck || s.jpegAcked.Load() != 0 || s.jpegSent.Load() != 1 ||
		s.opts.ProofRTT <= 0 || s.opts.ProofRTT > frameAckSlack || !s.autoWindow.Load() {
		return false
	}
	// 按窄带档的 1 Mbps 估算发送时间。小帧直接继续，首帧无确认也要放行。
	wire := time.Duration(s.firstBytes.Load()) * 8 * time.Microsecond
	if wire <= frameAckSlack {
		return false
	}
	budget := min(400*time.Millisecond, s.opts.ProofRTT+frameAckSlack+wire)
	elapsed := time.Duration(time.Now().UnixNano() - s.sentAt[1].Load())
	return elapsed >= 0 && elapsed < budget
}

// busy：上一帧还在等写出，或确认窗口已满。平台此时不必再编新画面。
func (s *session2) busy() bool {
	busy := len(s.video) > 0 || (s.ackOn.Load() && (s.windowFull() || s.awaitingFirstPaint()))
	// Linux 忙时每 4ms 重试，其他平台按采集频率重试。累计受阻的时间而非次数，
	// 并限制一次样本的时长，避免把静止画面算成网络积压。
	if !busy && s.blockedAt.Load() == 0 {
		return false
	}
	now := time.Now().UnixNano()
	var next int64
	if busy {
		next = now
	}
	if busy {
		s.busyAt.Store(now)
	}
	since := s.blockedAt.Swap(next)
	if since > 0 {
		since = max(since, s.burstUntil.Load())
	}
	if since > 0 && now > since {
		s.blockedNanos.Add(min(now-since, int64(time.Second/8)))
	}
	return busy
}

func (s *session2) wakeVideo() {
	select {
	case s.jpegAckWake <- struct{}{}:
	default:
	}
}

// 换网时旧窗口可能只有几帧。先把操作交给系统，若采集正在等确认，
// 允许下一张新画面临时多用一个位置。移动、滚轮和静止补帧不能借位。
func (s *session2) postInput(e screen.Event) error {
	s.noteEscape(e)
	if err := s.sys.Post(e); err != nil {
		return err
	}
	if e.Kind != "key_down" && e.Kind != "mouse_down" {
		return nil
	}
	now := time.Now()
	idle := now.Sub(s.lastPress)
	s.lastPress = now
	if !s.ackOn.Load() {
		return nil
	}
	// 只在房间抢先送达按下事件且视频仍走 PAC 时，为本次回显放行一帧。
	// 否则排在可靠输入之后的绘制确认会抵消提前送达的收益。
	early := s.inputRoom != nil && s.inputRace.enabled && s.inputRace.applied > s.inputRace.reliable &&
		s.auto == nil && s.cfg.Codec == screen.CodecH264 && !s.cfg.HEVC
	if early {
		if idle < time.Second/8 {
			return nil
		}
	} else if idle < statsInterval || s.paintBudget.Load() == 0 {
		// 自动档只照顾停顿后的第一次操作。
		return nil
	}
	acked := s.jpegAcked.Load()
	sent := s.jpegSent.Load()
	if acked > 0 && s.inputFrame.Load() <= acked && len(s.video) == 0 && s.windowFull() {
		if early {
			w := s.ackWindow.Load()
			started := s.sentAt[(acked+1)%frameAckMaxWindow].Load()
			if w <= 0 || w >= frameAckMaxWindow || sent-acked != uint64(w) || started <= 0 || now.UnixNano()-started > int64(roomReplyAge) {
				return nil
			}
		}
		s.inputFrame.Store(sent + 1)
		s.wakeVideo()
	}
	return nil
}

func (s *session2) windowFull() bool { return s.windowBlocked(0) }

// windowBlocked 同时限制在途帧数和排队时间。先读确认序号，避免并发发送时做无符号减法下溢。
func (s *session2) windowBlocked(reserve uint64) bool {
	acked := s.jpegAcked.Load()
	sent := s.jpegSent.Load()
	pending := sent - acked + reserve
	if pending < jpegWindowSize {
		return false
	}
	w := s.ackWindow.Load()
	budget := s.paintBudget.Load()
	if reserve == 0 && w > 0 && w < frameAckMaxWindow && sent+1 == s.inputFrame.Load() {
		if budget > 0 {
			w++
			budget += int64(paintSlack)
		} else if s.inputRoom != nil && !s.autoWindow.Load() {
			w++
			budget = int64(roomReplyAge)
		}
	}
	if w == 0 || pending >= uint64(w) {
		return true
	}
	// 首个 RTT 可能包含排队时间，自动档启动时每确认一帧再多放一帧。
	if s.autoWindow.Load() && pending >= jpegWindowSize+acked {
		return true
	}
	// 带宽突降时，旧帧可能还在网络中排队。暂停补满窗口，确认推进后自动恢复。
	if budget == 0 {
		budget = s.jpegBudget.Load()
	}
	if budget > 0 {
		started := s.sentAt[(acked+1)%frameAckMaxWindow].Load()
		return started > 0 && time.Now().UnixNano()-started > budget
	}
	return false
}

// startFrameAck 在 mu 内调用。先排入确认起点，再允许采集。
func (s *session2) startFrameAck(early bool) {
	marker := `{"type":"frame_ack_start"}`
	if early {
		s.earlyFrameAt = time.Now()
		marker = `{"type":"frame_ack_start","early":true}`
	}
	s.jpegAckRequested = true
	s.ackWindow.Store(jpegWindowSize)
	s.enqueueControl(outgoingControl{data: []byte(marker), startJPEGAck: true})
}

func (s *session2) observeStartupPaint(seq uint64, delay time.Duration, decodeMs *float64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rtt := s.startupRTT
	if rtt <= 0 || delay <= 0 || delay >= statsInterval || len(s.rtts) != 0 || s.auto == nil || s.cfg.Codec != screen.CodecH264 || s.cfg.FPS <= 0 {
		return
	}
	frame := time.Second / time.Duration(s.cfg.FPS)
	if seq == 1 {
		// 签名校验与视频走同一路径。为正常显示刷新保留最多半帧，
		// 扣除其余解码、绘制时间。缺少测量时要求设置消息也排过队。
		proof := s.opts.ProofRTT
		extra := delay - proof
		if decodeMs != nil {
			if !(*decodeMs >= 0 && *decodeMs < float64(delay)/float64(time.Millisecond)) {
				return
			}
			decode := time.Duration(*decodeMs * float64(time.Millisecond))
			extra -= max(0, decode-frame/2)
		} else if rtt <= proof+frame {
			return
		}
		size := s.firstBytes.Load()
		if proof <= 0 || extra <= 2*frame || time.Duration(s.blockedNanos.Load()) <= 2*frame ||
			size*8*int64(s.cfg.FPS) < int64(s.cfg.BitrateKbps)*1000 {
			return
		}
		if s.auto.LimitStartupRate(float64(size) * 8 / extra.Seconds() / 1000) {
			s.startupLimited = true
			s.push(s.nextConfig())
		}
		return
	}
	// 提前降档后用空载往返。其余情况若画面已排在控制消息后，等常规统计。
	if s.startupLimited {
		rtt = s.opts.ProofRTT
	} else if delay < rtt/2 || delay > rtt+2*frame {
		return
	}
	s.observeRTT(float64(rtt)/float64(time.Millisecond), s.cfg.FPS)
}

// noteSend 记下一帧开始写出时的情形。开始确认之前写出的帧也算在途，它们排在前面。
func (s *session2) noteSend(seq uint64, size int) {
	total, slot := s.videoBytes.Add(int64(size)), seq%frameAckMaxWindow
	s.totalAt[slot].Store(total)
	s.flightAt[slot].Store(total - s.ackedBytes.Load())
	s.sentAt[slot].Store(time.Now().UnixNano())
}

// observePaint 从一次确认估算可用码率：扣掉往返和显示刷新后，剩下的时间都花在发送
// 当时在途的字节上。刚直接升过档时，画面来得太慢就立即退回，不等两个统计周期。
func (s *session2) observePaint(seq uint64, delay time.Duration, flight int64, decodeMs *float64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rtt := s.pathRTT()
	if s.auto == nil || s.cfg.Codec != screen.CodecH264 || s.cfg.FPS <= 0 {
		return
	}
	if rtt <= 0 || delay <= 0 {
		return
	}
	extra := delay - time.Duration(rtt*float64(time.Millisecond))
	if decodeMs != nil && *decodeMs >= 0 && *decodeMs < float64(delay)/float64(time.Millisecond) {
		extra -= time.Duration(*decodeMs * float64(time.Millisecond))
	}
	// 不到一帧平均预算的小画面测不出带宽，变慢多半是抖动。它及时到达只算初步证据，
	// 不能盖掉大画面的结果。
	small := flight*8*int64(s.cfg.FPS) < int64(s.cfg.BitrateKbps)*1000
	if !small {
		s.lineKbps = math.Inf(1)
		if extra > time.Second/time.Duration(s.cfg.FPS) {
			s.lineKbps = float64(flight) * 8 / extra.Seconds() / 1000
		}
	}
	if extra <= paintSlack {
		if !small || s.paintKbps == 0 {
			s.paintKbps, s.slowPaints = math.Inf(1), 0
		}
		return
	}
	if small {
		return
	}
	s.paintKbps = float64(flight) * 8 / extra.Seconds() / 1000
	if seq > s.probeTo || s.startupLimited {
		return
	}
	// 没有解码耗时的确认可能只是第一次解码慢，要连续两次。
	if s.slowPaints++; s.slowPaints < 2 && decodeMs == nil {
		return
	}
	if s.auto.LimitProbe(s.paintKbps) {
		s.probeTo = 0
		s.push(s.nextConfig())
	}
}

// observeRTT 记一次往返，按最近几次里最小的那个重算绘制确认的窗口。
func (s *session2) observeRTT(rtt float64, fps int) {
	if rtt <= 0 || fps <= 0 || s.ackWindow.Load() == 0 {
		return
	}
	s.rtts = append(s.rtts, rtt)
	if s.baseRTT == 0 || rtt < s.baseRTT {
		s.baseRTT = rtt
	}
	if len(s.rtts) > rttSamples {
		s.rtts = s.rtts[1:]
	}
	s.updateWindow(fps)
}

func (s *session2) windowRTT() float64 {
	return max(s.pathFloorMs, slices.Min(s.rtts))
}

func (s *session2) updateWindow(fps int) {
	recent := s.windowRTT()
	autoH264 := s.auto != nil && s.cfg.Codec == screen.CodecH264
	mobile := autoH264 && s.opts.InitialFrameAck
	var budget time.Duration
	// 手机从 20 fps 恢复到 60 fps 的第一档也要限制积压时间。
	if autoH264 && (s.cfg.BitrateKbps > 3000 || mobile && s.cfg.BitrateKbps == 3000 || s.startupLimited && len(s.rtts) < 3) {
		budget = time.Duration(recent*float64(time.Millisecond)) + paintSlack
	}
	s.paintBudget.Store(int64(budget))
	// JPEG 是独立整帧，大帧在有序通道上排队时也会拖慢 pong。用会话最低
	// 往返加绘制余量限制最旧帧年龄，首次测量已拥堵时也不放大到秒级。
	// 保留两个在途位置，并在绘制确认推进时自动放行。不借用按键的额外帧。
	var jpegBudget time.Duration
	if s.cfg.Codec == screen.CodecJPEG {
		jpegBudget = min(350*time.Millisecond, time.Duration(s.baseRTT*float64(time.Millisecond))+frameAckSlack)
	}
	s.jpegBudget.Store(int64(jpegBudget))
	windowRTT := recent
	if autoH264 && fps >= 60 && slices.Max(s.rtts)-recent > 1000.0/float64(fps) {
		// 排队会把最近最小 RTT 一并抬高。波动超过一帧时，先用上涨部分抵扣
		// 窗口余量，至少保留一个当前往返的帧数。换网稳定后恢复余量。
		windowRTT = max(s.baseRTT, recent-float64(frameAckSlack/time.Millisecond))
	}
	w := frameWindow(windowRTT, fps)
	if s.jpeg444 != nil {
		w = jpegWindowSize
	}
	if s.auto != nil && s.tightWindow {
		w = min(w, max(2, 1+int64(math.Ceil(recent*float64(fps)/1000))))
	}
	// 换网后旧线路的最小往返可能还在。低码率下只试放至多两帧，
	// 避免旧窗口把 15 fps 硬性压到 8 fps。保留原始样本，下一次即能撤回。
	if n := len(s.rtts); mobile && fps <= 20 && s.cfg.BitrateKbps <= 1500 && n >= 2 {
		latest := s.rtts[n-1]
		if latest >= 2*recent && latest-recent >= float64(frameAckSlack/time.Millisecond) {
			w = min(w+2, frameWindow(latest, fps))
		}
	}
	s.ackWindow.Store(w)
}

// frameWindow 是「最小往返 + frameAckSlack」内按 fps 能发出的帧数，限在 2 到 frameAckMaxWindow。
func frameWindow(minRTTMs float64, fps int) int64 {
	span := minRTTMs + float64(frameAckSlack/time.Millisecond)
	n := int64(math.Ceil(span * float64(fps) / 1000))
	return min(max(n, 2), frameAckMaxWindow)
}

// supportsJPEGAck: JPEG acknowledgements (for relays and controllers from before frameAck) while
// the session sends JPEG. Once they run, the codec stays JPEG: such a relay rejects other frames.
func (s *session2) supportsJPEGAck() bool {
	return s.codec == screen.CodecJPEG
}

// jpegAckOnly: JPEG acknowledgements were asked for, not frame acknowledgements.
func (s *session2) jpegAckOnly() bool { return s.jpegAckRequested && s.ackWindow.Load() == 0 }

func (s *session2) clipState() (bool, string) {
	switch {
	case s.sys.Clipboard == nil:
		return false, "unsupported"
	case !s.canControl:
		return false, "view"
	case !s.clipOn:
		return false, ""
	}
	return true, ""
}

func (s *session2) clipActive() bool {
	on, _ := s.clipState()
	return s.active && on
}

func (s *session2) onReady(grantedControl bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopped || s.active || s.ctx.Err() != nil {
		return
	}
	// 共享的必须是所选的那块显示器，并且它还在。
	displays, err := s.sys.Displays()
	if err == nil && s.opts.Window != 0 {
		// 等确认时窗口可能挪过或换了显示器：同步完整的目标位置和尺寸。
		var d screen.Display
		if d, err = s.windowTarget(displays); err == nil {
			s.display = d
			displays = []screen.Display{s.display}
		}
	} else if err == nil {
		var d screen.Display
		if d, err = screen.PickDisplay(displays, s.display.Index); err == nil && d.ID != s.display.ID {
			err = errors.New("所选的显示器已改变。")
		}
	}
	if err != nil {
		s.cancel(err)
		return
	}
	s.displays = displays
	s.input.display = s.display
	s.active, s.host.started = true, true
	s.canControl = s.opts.Control && grantedControl && !s.downgraded
	mode := "view"
	if s.canControl {
		mode = "control"
	}
	if s.sys.OnReady != nil {
		s.sys.OnReady(mode)
	}
	clipboard, _ := s.clipState()
	ready := map[string]any{
		"type": "ready", "mode": mode, "protocol": 2, "displays": ShareDisplays(s.displays),
		"display": s.display.Index, "quality": string(s.quality), "codec": s.codec.String(), "clipboard": clipboard,
	}
	if s.supportsJPEGAck() {
		ready["jpegAck"] = true
	}
	// 绘制确认适用于所有编码：控制端画完（或丢掉）一帧就确认，在路上的帧不超过窗口。
	if s.sys.ExternalH264 == nil {
		ready["frameAck"] = true
	} else {
		ready["externalH264"] = true
	}
	ready["limits"] = true
	if s.sys.JPEG444 != nil && slices.Contains(s.sys.Codecs, screen.CodecJPEG) && s.sys.JPEG444() {
		s.jpeg444Capable = true
		ready["jpeg444"] = true
	}
	if len(s.displays) > 1 && s.sys.SideView != nil && s.sys.SideView() {
		ready["sideView"] = true
	}
	s.highFPSCapable = s.opts.HighFPS && s.codec == screen.CodecH264 && (s.sys.HighFPS == nil || s.sys.HighFPS())
	if s.highFPSCapable {
		ready["highFps"] = true
	}
	if s.sys.AV1 != nil && slices.Contains(s.sys.Codecs, screen.CodecH264) && s.sys.AV1() {
		s.av1Capable = true
		ready["av1"] = true
	}
	if s.sys.HEVC != nil && slices.Contains(s.sys.Codecs, screen.CodecH264) && s.sys.HEVC() {
		s.hevcCapable = true
		ready["hevc"] = true
		if s.sys.HDR != nil && s.opts.Window == 0 && s.sys.HDR() {
			s.hdrCapable = true
			ready["hdr"] = true
		}
		if s.sys.HEVC444 != nil && s.sys.HEVC444() {
			s.hevc444Capable = true
			ready["hevc444"] = true
		}
	}
	if s.opts.Window != 0 {
		ready["window"] = map[string]any{"id": s.window.ID, "app": s.window.App, "title": s.window.Title}
	}
	if s.audioAllowed {
		ready["audio"] = true
	}
	if s.canControl && s.mic.allowed {
		s.mic.offered = true
		ready["microphone"] = true
	} else {
		s.mic.allowed = false
	}
	if s.canControl && s.sys.Cursor != nil {
		ready["cursor"] = true
	}
	if s.canControl && s.sys.PreciseScroll {
		ready["preciseScroll"] = true
	}
	s.offerHost(ready)
	s.reportDesktop(ready)
	s.send(ready)
	if s.host.inheritedLock && s.canControl {
		s.sendHostState("")
	}
	if video := s.sys.ExternalH264; video != nil && len(video.Subscriber) != 0 {
		s.waitingForVideo = true
		offer := map[string]any{"type": "external_h264", "subscriber": video.Subscriber}
		if s.canControl && video.InputPackets != nil && s.opts.Window == 0 {
			s.offerInput(offer, video.InputPackets)
		}
		s.send(offer)
	} else if room := s.inputRoom; room != nil && s.canControl {
		offer := map[string]any{"type": "external_input", "subscriber": room.Subscriber}
		s.offerInput(offer, room.InputPackets)
		if s.inputRace.offered {
			s.send(offer)
		}
	}
	if s.opts.InitialFrameAck && s.auto != nil && s.codec == screen.CodecH264 {
		s.startFrameAck(true)
	}
	s.push(s.nextConfig())
	go s.statsLoop()
	if s.sys.Clipboard != nil {
		go s.clipboardLoop()
	}
	if s.canControl && s.sys.Cursor != nil {
		go s.cursorLoop()
	}
	if s.opts.Window != 0 {
		if s.canControl {
			s.raiseWindow()
		}
		go s.windowLoop()
	}
}

// windowTarget 读共享窗口此刻的位置，换算成一块「显示器」。调用方持有 s.mu 或还没开始会话。
func (s *session2) windowTarget(displays []screen.Display) (screen.Display, error) {
	if s.sys.Window == nil {
		return screen.Display{}, errors.New("这台设备不支持共享单个窗口。")
	}
	w, err := s.sys.Window(s.opts.Window)
	if err != nil {
		return screen.Display{}, errors.New("要共享的窗口已关闭或不在当前桌面。")
	}
	d, err := screen.WindowTarget(displays, w)
	if err != nil {
		return screen.Display{}, err
	}
	s.window = w
	return d, nil
}

// raiseWindow 把共享的窗口提到最前，最多每秒一次。持有 s.mu。
func (s *session2) raiseWindow() {
	if s.sys.Raise == nil || time.Since(s.raisedAt) < raiseInterval {
		return
	}
	s.raisedAt = time.Now()
	_ = s.sys.Raise(s.window)
}

// windowMisses 次连续读不到窗口才算关掉（约 2 秒）：系统偶尔有一次列不出窗口。
const windowMisses = 7

// windowLoop 跟着共享的窗口：挪动时立即改输入映射，改大小时按新尺寸重新编码，关掉时结束会话。
func (s *session2) windowLoop() {
	t := time.NewTicker(s.sys.WindowInterval)
	defer t.Stop()
	misses := 0
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-t.C:
		}
		displays, err := s.sys.Displays()
		s.mu.Lock()
		if s.stopped {
			s.mu.Unlock()
			return
		}
		var d screen.Display
		if err == nil {
			d, err = s.windowTarget(displays)
		}
		if err != nil {
			s.windowGone = true
			s.mu.Unlock()
			if misses++; misses < windowMisses {
				continue
			}
			s.cancel(errors.New("共享的窗口已关闭。"))
			return
		}
		misses, s.windowGone = 0, false
		resized := d.PixelWidth != s.display.PixelWidth || d.PixelHeight != s.display.PixelHeight
		if d != s.display || d != s.input.display {
			s.display = d
			s.displays = []screen.Display{d}
			s.input.display = d
			if resized {
				s.push(s.nextConfig())
			}
		}
		s.mu.Unlock()
	}
}

// 先还原帧率，再还原编码格式。只有常规 H.264 也失败才使用 JPEG。
func (s *session2) onCodecFailed(c screen.VideoCodec, cause error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopped || c != screen.CodecH264 || s.h264Failed {
		return
	}
	var failure *screen.VideoFailure
	if errors.As(cause, &failure) && failure.Config.Seq != s.cfg.Seq {
		return
	}
	if s.cfg.FPS > screen.H264FPS {
		s.limits.FPS = screen.H264FPS
		s.sys.Record("share settings: high frame rate unavailable, retry at 60 fps")
		s.push(s.nextConfig())
		return
	}
	if s.cfg.AV1 || s.cfg.HEVC {
		s.fallbackFormat()
		return
	}
	if !slices.Contains(s.sys.Codecs, screen.CodecJPEG) {
		s.cancel(errors.New("this device can no longer encode the screen"))
		return
	}
	s.h264Failed = true
	if s.codec == screen.CodecH264 {
		s.codec = screen.CodecJPEG
		s.sys.Record(fmt.Sprintf("share settings: codec jpeg (h264 failed: %v)", cause))
		s.push(s.nextConfig())
	}
}

// The original H.264 channel is still usable after an optional encoder fails.
func (s *session2) fallbackFormat() {
	from := "hevc"
	if s.cfg.HDR {
		from = "hdr"
		s.hdrCapable = false
	} else if s.cfg.AV1 {
		from = "av1"
		s.av1Capable = false
	} else {
		s.hevcCapable = false
		s.hevc444Capable = false
	}
	s.av1, s.hdr, s.hevc = false, false, false
	s.hevc444 = hevc444Mode{}
	s.send(map[string]any{"type": "codec_fallback", "from": from})
	s.sys.Record("share settings: " + from + " encoder unavailable")
	s.push(s.nextConfig())
}

func (s *session2) requestKeyframe() {
	s.hevc444.keyWanted = true
	c := s.cfg
	c.Keyframe++
	s.push(c)
}

func (s *session2) onFrame(f screen.Frame) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.active || s.waitingForVideo || s.ctx.Err() != nil {
		return
	}
	info, ok := s.history[f.Seq]
	if !ok || (s.announced && f.Seq < s.shown.Seq) {
		return // 旧配置编出来、晚到的帧
	}
	fullColor := info.cfg.Codec == screen.CodecJPEG && info.cfg.JPEGQuality == 1
	if fullColor && !s.acceptJPEG444(f) {
		return
	}
	if info.cfg.HDR && f.Key && !screen.HEVCMain10(f.Data) {
		if f.Seq == s.cfg.Seq {
			s.fallbackFormat()
		}
		return
	}
	if len(f.Data) == 0 {
		return
	}
	if info.cfg.HEVC444 && f.Key && !screen.HEVC444(f.Data) {
		if f.Seq == s.cfg.Seq {
			s.fallbackHEVC444("encoder")
		}
		return
	}
	if f.Key {
		s.hevc444.keyWanted = false
	}
	if len(f.Data) > MaxVideoData {
		s.cancel(errors.New("screen frame exceeds limit"))
		return
	}
	var streamMsg []byte
	var switchDisp *screen.Display
	if !s.announced || f.Seq != s.shown.Seq || f.Codec != s.shown.Codec || f.Width != s.shown.Width || f.Height != s.shown.Height {
		// 新的 stream 之后的第一帧一定是关键帧。
		if !f.Key {
			s.requestKeyframe()
			return
		}
		disp := info.cfg.Display
		switchDisp = &disp
		msg := map[string]any{
			"type": "stream", "codec": f.Codec.String(), "codecString": codecString(f.Codec, info.cfg.HEVC, f.Data),
			"width": f.Width, "height": f.Height, "fps": info.cfg.FPS, "display": info.cfg.Display.Index,
			"quality": string(info.tier),
		}
		if fullColor {
			msg["jpeg444"] = true
		}
		if info.cfg.AV1 {
			codec := screen.AV1CodecString(f.Data)
			if codec == "" {
				if f.Seq == s.cfg.Seq {
					s.fallbackFormat()
				}
				return
			}
			msg["av1"] = true
			msg["codecString"] = codec
		}
		if info.cfg.HDR {
			msg["hdr"] = true
		}
		if info.cfg.HEVC {
			msg["hevc"] = true
		}
		if info.cfg.HEVC444 {
			msg["hevc444"] = true
		}
		var err error
		streamMsg, err = json.Marshal(msg)
		if err != nil {
			s.cancel(err)
			return
		}
		s.announced = true
		s.shown = screen.Frame{Seq: f.Seq, Codec: f.Codec, Width: f.Width, Height: f.Height}
	}
	s.encodeSum += f.EncodeMs
	s.encodeN++
	if f.Codec == screen.CodecH264 {
		s.noteBurst(f)
	}
	// Couple stream announcement and display transition to the video item so the writer
	// never emits a new-display `stream` ahead of an already-popped old-display frame.
	q := queuedVideo{frame: f, stream: streamMsg, disp: switchDisp}
	if f.Codec == screen.CodecH264 {
		highFPS := s.cfg.FPS > screen.H264FPS && f.Seq == s.cfg.Seq
		if highFPS {
			s.highFPS.observe(f, s.cfg.FPS, s.sys.StatsInterval)
		}
		// 一个 H.264 帧丢了，后面的增量帧都引用不到它：丢掉它们，直到下一个关键帧。
		if f.Key {
			s.h264Broken = false
		} else if s.h264Broken {
			return
		}
		if !f.Key {
			select {
			case s.video <- q:
			default:
				// 队列满了：排着的帧和之前的帧是连贯的，留下它们，丢这一帧并要关键帧。
				if s.auto != nil {
					s.auto.ObserveDrops(1)
				}
				if highFPS {
					s.highFPS.busy = true
				}
				s.h264Broken = true
				s.requestKeyframe()
			}
			return
		}
		// 关键帧不依赖之前的帧：排着的旧帧都可以不要了（带着的 stream 消息转给它）。
		for {
			select {
			case prev := <-s.video:
				if q.stream == nil && prev.stream != nil {
					q.stream, q.disp = prev.stream, prev.disp
				}
				continue
			default:
			}
			break
		}
		s.video <- q
		return
	}
	select {
	case prev := <-s.video:
		// Either the previous frame or the incoming one cannot be sent in time.
		if fullColor && prev.frame.Seq == f.Seq {
			s.jpeg444.busy = true
		}
		if s.auto != nil {
			s.auto.ObserveDrops(1)
		}
		if q.stream == nil && prev.stream != nil {
			if !f.Key {
				s.video <- prev
				return
			}
			q.stream = prev.stream
			q.disp = prev.disp
		}
	default:
	}
	s.video <- q
}

// write 是唯一往标准输出写的地方。控制消息优先，视频只送最新的一帧。
func (s *session2) write(out io.Writer, finished <-chan error) error {
	var lastSentSeq uint64
	var jpegWindow bool
	writeControl := func(m outgoingControl) error {
		if s.ctx.Err() != nil {
			return nil
		}
		if err := WriteFrame(out, FrameControl, m.data); err != nil {
			return err
		}
		if m.startJPEGAck {
			jpegWindow = true
			s.ackOn.Store(true)
		}
		return nil
	}
	drainControl := func() error {
		for {
			select {
			case m := <-s.ctrl:
				if err := writeControl(m); err != nil {
					return err
				}
			default:
				return nil
			}
		}
	}
	for {
		select {
		case err := <-finished:
			if err != nil {
				return WriteFrame(out, FrameControl, errorPayload2(err))
			}
			return nil
		default:
		}
		if err := drainControl(); err != nil {
			return err
		}
		video := s.video
		if jpegWindow && s.windowFull() {
			// Keep replacing the waiting frame until the viewer paints one already in flight.
			video = nil
		}
		select {
		case err := <-finished:
			if err != nil {
				return WriteFrame(out, FrameControl, errorPayload2(err))
			}
			return nil
		case m := <-s.ctrl:
			if err := writeControl(m); err != nil {
				return err
			}
		case c := <-s.clip:
			if s.ctx.Err() == nil {
				if err := WriteFrame(out, FrameClipboard, c); err != nil {
					return err
				}
			}
		case chunk := <-s.host.imageOut:
			if s.ctx.Err() == nil {
				if err := WriteFrame(out, FrameImage, chunk); err != nil {
					return err
				}
			}
		case sound := <-s.audio:
			if err := drainControl(); err != nil {
				return err
			}
			if s.ctx.Err() == nil && sound.id == s.audioID() && time.Since(sound.at) <= 80*time.Millisecond {
				if err := WriteFrame(out, FrameAudio, sound.pcm); err != nil {
					return err
				}
			}
		case <-s.jpegAckWake:
			continue
		case q := <-video:
			if err := drainControl(); err != nil {
				return err
			}
			if s.ctx.Err() != nil {
				continue
			}
			if q.frame.Seq < lastSentSeq {
				continue
			}
			if q.stream != nil {
				if err := WriteFrame(out, FrameControl, q.stream); err != nil {
					return err
				}
				if s.ctx.Err() != nil {
					continue
				}
				if q.disp != nil && s.opts.Window == 0 {
					s.mu.Lock()
					if !s.stopped && (s.input.display.ID != q.disp.ID || s.input.display.Index != q.disp.Index) {
						s.input.reset() // 释放旧显示器上按住的键，等新屏首帧完全写出后再切坐标
					}
					s.mu.Unlock()
				}
			}
			f := q.frame
			header, err := EncodeVideoHeader(VideoHeader{Codec: f.Codec, Key: f.Key, Width: f.Width, Height: f.Height, CaptureMs: f.CaptureMs})
			if err != nil {
				return err
			}
			if s.ctx.Err() != nil {
				continue
			}
			if jpegWindow {
				// Reserve before writing: a pipe reader may paint and ACK before Write returns.
				seq := s.jpegSent.Add(1)
				if seq == 1 && s.opts.InitialFrameAck && f.Codec == screen.CodecH264 {
					s.firstBytes.Store(int64(len(f.Data)))
				}
				s.noteSend(seq, len(f.Data))
			} else {
				s.videoBytes.Add(int64(len(f.Data)))
			}
			if transport := s.sys.ExternalH264; transport != nil {
				if f.Codec != screen.CodecH264 {
					return errors.New("unexpected external video codec")
				}
				err = transport.WritePacket(FrameVideo, header, f.Data)
			} else {
				err = WriteFrame(out, FrameVideo, header, f.Data)
			}
			if err != nil {
				return err
			}
			if s.ctx.Err() != nil {
				continue
			}
			if q.disp != nil && s.opts.Window == 0 {
				s.mu.Lock()
				if !s.stopped && (s.input.display.ID != q.disp.ID || s.input.display.Index != q.disp.Index) {
					s.input.reset()
					s.input.display = *q.disp // 新屏首帧已完整写出，之后控制端收到的输入映射到新显示器
				}
				s.mu.Unlock()
			}
			lastSentSeq = f.Seq
			s.sentFrames.Add(1)
			s.sentBytes.Add(int64(VideoHeaderBytes + len(f.Data)))
		}
	}
}

func (s *session2) read(in io.Reader, lastSeen *time.Timer) {
	for {
		t, payload, err := ReadFrame(in, FrameControl, FrameClipboard, FrameMicrophone, FrameImage)
		if s.ctx.Err() != nil {
			return
		}
		if err != nil {
			if errors.Is(err, io.EOF) {
				err = nil
			}
			s.cancel(err)
			return
		}
		lastSeen.Reset(peerTimeout)
		if t == FrameMicrophone {
			if err := s.receiveMicrophone(payload); err != nil {
				s.cancel(err)
				return
			}
			continue
		}
		if t == FrameImage {
			if err := s.receiveImage(payload); err != nil {
				s.cancel(err)
				return
			}
			continue
		}
		if t == FrameClipboard {
			if err := s.receiveClipboard(payload); err != nil {
				s.cancel(err)
				return
			}
			continue
		}
		if err := s.handle(payload); err != nil {
			s.cancel(err)
			return
		}
		if s.ctx.Err() != nil {
			return
		}
	}
}

var errInvalidMessage = &ProtocolError{"invalid screen message"}

// countOf 把统计里的帧数当计数用：小数向上取整（有丢就算丢），负数和非数当 0。
func countOf(v float64) int {
	if !(v > 0) || math.IsInf(v, 0) {
		return 0
	}
	return int(math.Min(math.Ceil(v), 1e6))
}

func (s *session2) handle(payload []byte) error {
	var m control2
	if !isJSONObject(payload) || json.Unmarshal(payload, &m) != nil {
		return errInvalidMessage
	}
	switch m.Type {
	case "ping":
		pong := map[string]any{"type": "pong"}
		if len(m.T) > 0 {
			var t float64
			if json.Unmarshal(m.T, &t) != nil {
				return errInvalidMessage
			}
			pong["t"] = m.T
		}
		s.mu.Lock()
		s.reportDesktop(pong)
		s.send(pong)
		s.mu.Unlock()
	case "unlock_prepare", "unlock_cancel", "unlock_submit":
		s.handleUnlock(m.Type, payload)
	case "stop":
		s.cancel(nil)
	case "input":
		return s.handleInput(payload, false)
	case "settings":
		return s.applySettings(m)
	case "virtual_display":
		return s.changeVirtualDisplay(m)
	case "drive_mount":
		s.driveMount(m)
	case "drive_reply":
		s.driveReply(m)
	case "clipboard_files":
		s.receiveFiles(m)
	case "clipboard_pack":
		s.packFiles(m.Offer)
	case "image_ack":
		if m.ID != nil {
			s.imageAcked(*m.ID)
		}
	case "external_input_ready":
		s.mu.Lock()
		if s.inputRoom != nil && s.active && s.canControl && m.InputV1 && s.inputRace.offered && !s.inputRace.enabled {
			s.inputRace.enabled = true
		}
		s.mu.Unlock()
	case "external_h264_ready":
		s.mu.Lock()
		if s.active && s.waitingForVideo {
			s.waitingForVideo = false
			s.inputRace.enabled = m.InputV1 && s.inputRace.offered && s.canControl
			s.requestKeyframe()
			if s.sys.ExternalH264.Renew != nil {
				go s.renewVideo()
			}
		}
		s.mu.Unlock()
	case "external_h264_renewed":
		s.mu.Lock()
		if s.active && !s.stopped && s.videoRenewAck != nil {
			close(s.videoRenewAck)
			s.videoRenewAck = nil
		}
		s.mu.Unlock()
	case "keyframe":
		s.mu.Lock()
		s.requestKeyframe()
		s.mu.Unlock()
	case "jpeg_ack", "frame_ack":
		// Only the input reader updates jpegAcked. Never grant credit for a future sequence.
		if m.Seq != nil && *m.Seq > s.jpegAcked.Load() && *m.Seq <= s.jpegSent.Load() {
			if sent := s.sentAt[*m.Seq%frameAckMaxWindow].Load(); sent > 0 {
				delay := time.Now().UnixNano() - sent
				if delay > s.maxPaintDelay.Load() {
					s.maxPaintDelay.Store(delay)
				}
				if *m.Seq <= 2 && s.opts.InitialFrameAck && m.Type == "frame_ack" {
					s.observeStartupPaint(*m.Seq, time.Duration(delay), m.DecodeMs)
				}
				slot := *m.Seq % frameAckMaxWindow
				s.ackedBytes.Store(s.totalAt[slot].Load())
				s.observePaint(*m.Seq, time.Duration(delay), s.flightAt[slot].Load(), m.DecodeMs)
			}
			s.jpegAcked.Store(*m.Seq)
			s.wakeVideo()
		}
	case "stats":
		s.mu.Lock()
		if s.jpeg444 != nil && ((m.Dropped != nil && *m.Dropped > 0) ||
			(m.DecodeMs != nil && *m.DecodeMs > 1000/jpeg444FPS)) {
			s.jpeg444.busy = true
		}
		if s.cfg.FPS > screen.H264FPS && ((m.Dropped != nil && *m.Dropped > 0) ||
			(m.DecodeMs != nil && *m.DecodeMs > 2000/float64(s.cfg.FPS))) {
			s.highFPS.busy = true
		}
		if (m.Dropped != nil && *m.Dropped > 0) ||
			(m.DecodeMs != nil && *m.DecodeMs > 2000/float64(max(1, s.cfg.FPS))) {
			s.hevc444.busy = true
		}
		if s.auto != nil {
			dropped, decode := 0, 0.0
			if m.Dropped != nil {
				dropped = countOf(*m.Dropped)
			}
			if m.DecodeMs != nil {
				decode = *m.DecodeMs
			}
			s.auto.ObserveStats(m.FPS != nil && *m.FPS > 0, dropped, decode)
			// 控制端不发绘制确认，直接升到的尺寸就没法核对。退回起步档，照常逐级升。
			if s.active && s.probeTo > 0 && !s.jpegAckRequested {
				s.probeTo = 0
				if s.auto.LimitProbe(0) {
					s.push(s.nextConfig())
				}
			}
		}
		if m.RTTMs != nil {
			s.observeRTT(*m.RTTMs, s.cfg.FPS)
			// 换了线路时只改这一项，画面流不中断。
			c := s.cfg
			c.IdleCreditMs = s.idleCredit(screen.Profile{FPS: c.FPS, BitrateKbps: c.BitrateKbps})
			if c.Codec == s.codec && c != s.cfg {
				s.push(c)
			}
		}
		s.mu.Unlock()
	case "relay_stats":
		s.mu.Lock()
		if s.auto != nil && m.Dropped != nil {
			s.auto.ObserveDrops(countOf(*m.Dropped))
		}
		s.mu.Unlock()
	default:
		return errors.New("unknown screen message")
	}
	return nil
}

// applySettings 先检查全部字段，全都合法才一起生效。
func (s *session2) applySettings(m control2) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	limits := s.limits
	if m.Limits != nil {
		parsed, ok := parseLimits(m.Limits)
		if !ok {
			return errors.New("invalid encoding limits")
		}
		limits = parsed
	}
	display, quality, codec := s.display, s.quality, s.codec
	if s.jpeg444 != nil && m.JPEG444 != nil && !*m.JPEG444 {
		quality, codec = s.jpeg444.quality, s.jpeg444.codec
	}
	if m.Display != nil {
		displays, err := s.sys.Displays()
		if err != nil {
			return err
		}
		n := *m.Display
		if n != math.Trunc(n) || n < 1 || n > 64 {
			return fmt.Errorf("display must be a whole number from 1, not %v", n)
		}
		if s.opts.Window != 0 {
			if int(n) != s.display.Index {
				return errors.New("a window share keeps its window")
			}
			displays = s.displays
		}
		d, err := screen.PickDisplay(displays, int(n))
		if err != nil {
			return fmt.Errorf("no display %d", int(n))
		}
		if s.opts.Window != 0 {
			d = s.display
		}
		if w, h := pixelSize(d); w < 1 || h < 1 {
			return fmt.Errorf("display %d is unavailable", int(n))
		}
		s.displays, display = displays, d
	}
	if m.Quality != nil {
		q, ok := screen.ParseQuality(*m.Quality)
		if !ok {
			return errors.New("quality must be auto, smooth, balanced, high or original")
		}
		quality = q
	}
	if m.Codec != nil {
		c, ok := screen.ParseCodec(*m.Codec)
		if !ok || !slices.Contains(s.sys.Codecs, c) {
			return fmt.Errorf("codec %q is not available on this device", *m.Codec)
		}
		if !s.jpegAckOnly() {
			codec = c
		}
	}
	if s.h264Failed {
		codec = screen.CodecJPEG
	}
	if m.Mode != nil && *m.Mode != "view" {
		return errors.New("a session can only change from control to view")
	}
	viewW, viewH := s.viewW, s.viewH
	if v := m.Viewport; v != nil {
		if v.Width != math.Trunc(v.Width) || v.Height != math.Trunc(v.Height) || v.Width < 0 || v.Height < 0 ||
			v.Width > maxViewport || v.Height > maxViewport {
			return fmt.Errorf("viewport must be whole device pixels from 0 to %d", maxViewport)
		}
		viewW, viewH = int(v.Width), int(v.Height)
	}

	if limits.FPS > screen.H264FPS && (!s.highFPSCapable || quality != screen.QualityOriginal ||
		codec != screen.CodecH264 || !s.active || !s.jpegAckRequested || s.ackWindow.Load() == 0) {
		limits.FPS = screen.H264FPS
	}
	s.configureJPEG444(m, codec, quality)
	if m.FrameAck && !s.earlyFrameAt.IsZero() {
		if rtt := time.Since(s.earlyFrameAt); rtt > 0 && rtt < statsInterval {
			s.startupRTT = rtt
		}
		s.earlyFrameAt = time.Time{}
	}
	if m.FrameAck && s.active && !s.jpegAckRequested && s.sys.ExternalH264 == nil {
		s.startFrameAck(false)
	} else if m.JPEGAck && s.active && !s.jpegAckRequested && s.supportsJPEGAck() {
		s.jpegAckRequested = true
		s.enqueueControl(outgoingControl{data: []byte(`{"type":"jpeg_ack_start"}`), startJPEGAck: true})
	}
	clipBefore, _ := s.clipState()
	var changes []string
	if m.Mode != nil && !s.downgraded && (s.canControl || (!s.active && s.opts.Control)) {
		s.downgraded = true
		s.canControl = false
		s.unlockUntil = time.Time{}
		s.revokeMicrophone()
		s.input.reset()
		changes = append(changes, "mode view")
	}
	if display.Index != s.display.Index || display.ID != s.display.ID {
		s.unlockUntil = time.Time{}
		changes = append(changes, fmt.Sprintf("display %d", display.Index))
	}
	if quality != s.quality {
		changes = append(changes, "quality "+string(quality))
		s.auto = nil
		if quality == screen.QualityAuto {
			s.startAuto()
		}
	}
	if codec != s.codec {
		changes = append(changes, "codec "+codec.String())
	}
	s.display, s.quality, s.codec = display, quality, codec
	s.limits = limits
	if m.Audio != nil && s.active && s.audioAllowed {
		s.setAudio(*m.Audio)
	}
	if m.Microphone != nil && s.active && s.canControl && s.mic.allowed && s.mic.offered {
		s.setMicrophone(*m.Microphone)
	}
	s.viewW, s.viewH = viewW, viewH
	changes = append(changes, s.applyHost(m)...)
	if m.HDR != nil && s.hdrCapable && *m.HDR != s.hdr {
		s.hdr = *m.HDR
		if s.hdr {
			s.hevc = false
			s.av1 = false
			s.hevc444 = hevc444Mode{}
		}
		changes = append(changes, fmt.Sprintf("hdr %t", s.hdr))
	}
	if m.AV1 != nil && s.av1Capable && *m.AV1 != s.av1 {
		s.av1 = *m.AV1
		if s.av1 {
			s.hdr = false
			s.hevc = false
			s.hevc444 = hevc444Mode{}
		}
		changes = append(changes, fmt.Sprintf("av1 %t", s.av1))
	}
	if m.HEVC != nil && s.hevcCapable && *m.HEVC != s.hevc {
		s.hevc = *m.HEVC
		if s.hevc {
			s.hdr = false
			s.av1 = false
		}
		changes = append(changes, fmt.Sprintf("hevc %t", s.hevc))
	}
	if s.configureHEVC444(m.HEVC444) {
		if s.hevc444.on {
			s.hdr = false
			s.av1 = false
		}
		changes = append(changes, fmt.Sprintf("hevc444 %t", s.hevc444.on))
	}
	if m.Clipboard != nil && *m.Clipboard != s.clipOn {
		s.clipOn = *m.Clipboard
		if !s.clipOn {
			s.files.revoke()
		}
		changes = append(changes, fmt.Sprintf("clipboard %t", s.clipOn))
	}
	s.push(s.nextConfig())
	if clipAfter, _ := s.clipState(); clipAfter && !clipBefore {
		s.clipEpoch++
	}
	if clipAfter, reason := s.clipState(); s.active && clipAfter != clipBefore {
		state := map[string]any{"type": "clipboard_state", "enabled": clipAfter}
		if reason != "" {
			state["reason"] = reason
		}
		s.send(state)
	}
	if len(changes) > 0 {
		s.sys.Record("share settings: " + strings.Join(changes, ", "))
	}
	return nil
}

// 一般要等到一整窗的 RTT 稳定且与绘制延迟相符，避免把排队误判为有余量。
func (s *session2) paintKeepsUp(delay time.Duration) bool {
	if s.baseRTT <= 0 || delay <= 0 {
		return false
	}
	ms := float64(delay) / float64(time.Millisecond)
	if ms <= max(s.baseRTT, s.pathFloorMs)+autoFrameMs {
		return true
	}
	// 往返翻倍后，窄带档可能要等十几秒才能恢复帧率。至少四次报告
	// 都稳定在半帧内，且最大绘制延迟和 RTT 相差不超过两帧，才提前尝试。
	if n := len(s.rtts); n >= 4 && s.cfg.Codec == screen.CodecH264 && s.cfg.FPS < 30 {
		tail := s.rtts[n-4:]
		floor := slices.Min(tail)
		if slices.Max(tail)-floor <= autoFrameMs/2 {
			gap := math.Abs(ms - floor)
			// 手机换网后已可单独扩大窗口。提前升帧率还要核对空载往返，
			// 避免把共同排队当成余量。留一帧给显示刷新、半帧给传输与解码。
			if s.opts.InitialFrameAck {
				if ms <= s.baseRTT+1.5*autoFrameMs && gap <= 1.5*autoFrameMs {
					return true
				}
			} else if floor >= 2*s.baseRTT && floor-s.baseRTT >= float64(frameAckSlack/time.Millisecond) && gap <= 2*autoFrameMs {
				return true
			}
		}
	}
	if len(s.rtts) < rttSamples {
		return false
	}
	recent := slices.Min(s.rtts)
	return slices.Max(s.rtts)-recent <= autoFrameMs && math.Abs(ms-recent) <= autoFrameMs
}

// 换网时用连续两个受阻周期的最大确认耗时核对 RTT。旧客户端的平滑
// ping 需要时间追上新线路，新客户端实测的大幅跳变则可直接与两次确认比较。
func (s *session2) refreshBlockedWindow(previous, delay time.Duration) {
	n := len(s.rtts)
	if s.pathFloorMs > 0 || n < 2 || previous <= 0 || delay <= 0 {
		return
	}
	latest := s.rtts[n-1]
	rise := latest - s.rtts[n-2]
	// 控制端每秒上报统计，每两秒才测一次往返。首个受阻周期就已
	// 上报的 RTT 跃升，允许再用两次绘制耗时核对。8、10 fps 档
	// 采样稀疏，仍要求测到新的变化，避免在窄带上误扩窗口。
	repeated := rise == 0 && n >= 3 && s.cfg.FPS >= 15
	if repeated {
		rise = latest - s.rtts[n-3]
	}
	if rise <= 0 || latest-slices.Min(s.rtts) < float64(frameAckSlack/time.Millisecond) ||
		latest > float64(delay)/float64(time.Millisecond)+autoFrameMs {
		return
	}
	// 重复值没有提供新的往返测量。两次确认都在两帧内，且至少
	// 有一次在一帧内，才按线路变化处理，减少把持续排队当作换网的机会。
	firstGap := math.Abs(latest - float64(previous)/float64(time.Millisecond))
	lastGap := math.Abs(latest - float64(delay)/float64(time.Millisecond))
	confirmedJump := latest >= 2*s.baseRTT && rise >= 3*autoFrameMs &&
		max(firstGap, lastGap) <= 2*autoFrameMs && (!repeated || min(firstGap, lastGap) <= autoFrameMs)
	if !confirmedJump && (repeated || math.Abs(float64(delay-previous)/float64(time.Millisecond)) > autoFrameMs/2) {
		return
	}
	if rise >= 3*autoFrameMs {
		// 单次跃升至少三帧。扣掉半帧绘制开销，保留原始样本以便回退。
		s.pathFloorMs = max(latest, float64(min(previous, delay))/float64(time.Millisecond)-autoFrameMs/2)
	} else {
		s.rtts = s.rtts[n-1:]
	}
	s.tightWindow = false
	s.updateWindow(s.cfg.FPS)
}

// 同一编码器可能并行处理两帧，也可能在提交一帧时一直等到它编完。
// 同时看本地实际出帧和慢帧耗时，避免用单次延迟推断并行编码器的吞吐。
type highFPSWindow struct {
	busy         bool // 发送队列已满或控制端报告丢帧、解码过慢
	frames, slow int
	slowMs       float64
}

const highFPSMinRate = 0.8

func (w *highFPSWindow) observe(f screen.Frame, fps int, interval time.Duration) {
	w.frames++
	if !f.Key && f.EncodeMs > 1000/(highFPSMinRate*float64(fps)) {
		w.slow++
		// 一帧最多计入八分之一个周期，静止后的少量补帧或突刺不能占满窗口。
		w.slowMs += min(f.EncodeMs, interval.Seconds()*1000/8)
	}
}

func (w highFPSWindow) encoderOverloaded(fps int, interval time.Duration) bool {
	// 出帧低于目标的 80%，过半帧太慢，且慢帧的累计耗时至少相当于周期的 80%。
	return float64(w.frames) < highFPSMinRate*float64(fps)*interval.Seconds() &&
		w.slow*2 > w.frames && w.slowMs >= highFPSMinRate*interval.Seconds()*1000
}

// adjustQuality 在 mu 下逐秒采样。只在绘制确认几乎与网络往返一样快、
// 而且帧率跟得上时，才认为有余量。静止画面和单次很快的确认都不够。
func (s *session2) adjustQuality(ack uint64, deliveredFPS, encode float64, blocked, delay time.Duration) {
	if s.jpeg444 != nil {
		s.adjustJPEG444(encode, delay)
		return
	}
	if s.cfg.FPS > screen.H264FPS {
		window := s.highFPS
		s.highFPS = highFPSWindow{}
		congested := window.busy || blocked >= s.sys.StatsInterval/4 || !s.announced || s.shown.Seq != s.cfg.Seq
		if !congested && !window.encoderOverloaded(s.cfg.FPS, s.sys.StatsInterval) {
			s.highFPSBadRun = 0
			return
		}
		// 只有连续两次都能编码和交付 90 fps，且瓶颈仅在编码时才保留高刷。
		// 网络积压、解码丢帧或未能切流时仍直接退回低延迟的 60 fps。
		keep90 := s.cfg.FPS > 90 && !congested && deliveredFPS >= 90 &&
			float64(window.frames) >= 90*s.sys.StatsInterval.Seconds()
		s.highFPSBadRun++
		if s.highFPSBadRun == 1 {
			s.highFPSKeep90 = keep90
			return
		}
		s.limits.FPS = screen.H264FPS
		if s.highFPSKeep90 && keep90 {
			s.limits.FPS = 90
		}
		s.push(s.nextConfig())
		return
	}
	if s.hevc444.on && s.adjustHEVC444(encode, blocked) {
		return
	}
	s.fastStart = false
	if s.auto == nil {
		return
	}
	// 恢复低延迟、没有新确认或平滑值已经追上时，立即撤销临时估计。
	if s.pathFloorMs > 0 && (delay <= 0 || float64(delay)/float64(time.Millisecond)+autoFrameMs < s.pathFloorMs ||
		slices.Min(s.rtts) >= s.pathFloorMs) {
		s.pathFloorMs = 0
		s.updateWindow(s.cfg.FPS)
	}
	// Busy 在编码前跳过了画面，即使没有丢帧，采集也可能长时间在等。
	congested := blocked >= s.sys.StatsInterval/4
	previous := s.blockedPaint
	s.blockedPaint = 0
	if congested {
		if ack < s.oldFrames {
			return // 旧档画面还没排空，不能用这些确认再次降档。
		}
		if s.cfg.Codec == screen.CodecH264 && s.ackOn.Load() && deliveredFPS > 0 {
			s.blockedPaint = delay
			s.refreshBlockedWindow(previous, delay)
		}
		s.auto.ObserveBacklog(s.codec, deliveredFPS)
	} else {
		// 额外用时不超过一帧（60fps）。有抖动时，恢复正常窗口。
		s.tightWindow = s.paintKeepsUp(delay) && deliveredFPS >= float64(s.cfg.FPS)*0.8
		if s.tightWindow {
			s.auto.ObserveHeadroom()
		}
	}
	if encode > 0 {
		s.auto.ObserveEncode(encode)
	}
	if s.encodeLate {
		s.auto.ObserveEncoderLate()
	}
	// 静止：没有新画面，当前 stream 的最后一帧已经画出。
	still := deliveredFPS == 0 && blocked == 0 && s.ackOn.Load() && ack > 0 && ack == s.jpegSent.Load() &&
		len(s.video) == 0 && s.announced && s.shown.Seq == s.cfg.Seq && s.cfg.Codec == screen.CodecH264
	if still {
		s.auto.ObserveSettled(s.paintKbps)
	}
	if s.ackOn.Load() && len(s.rtts) >= 2 {
		s.auto.ObserveMinRTT(s.windowRTT())
	}
	if s.auto.Tick() {
		s.startupLimited = false
		if still {
			s.startProbe()
		}
		s.push(s.nextConfig())
	}
}

// encoderLate：实际编出的帧率不到目标的八成，而且至少两成新画面因编码器来不及没采成。
// 单看帧率会把每秒 24 帧的视频当作过载，单看漏采会把偶尔一次突刺当作过载。
func encoderLate(frames, skipped, fps int, interval time.Duration) bool {
	return float64(frames) < highFPSMinRate*float64(fps)*interval.Seconds() &&
		float64(skipped) >= (1-highFPSMinRate)*float64(frames+skipped) && skipped > 1
}

func (s *session2) statsLoop() {
	ticker := time.NewTicker(s.sys.StatsInterval)
	defer ticker.Stop()
	var lastAck uint64
	var idleTicks int
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-ticker.C:
		}
		seconds := s.sys.StatsInterval.Seconds()
		frames, bytes := s.sentFrames.Swap(0), s.sentBytes.Swap(0)
		blocked := time.Duration(s.blockedNanos.Swap(0))
		delay := time.Duration(s.maxPaintDelay.Swap(0))
		ack := s.jpegAcked.Load()
		delivered := frames
		if s.ackOn.Load() {
			delivered = int64(ack - lastAck)
		}
		lastAck = ack
		s.mu.Lock()
		encode := 0.0
		if s.encodeN > 0 {
			encode = s.encodeSum / float64(s.encodeN)
		}
		s.encodeLate = encoderLate(s.encodeN, int(s.encodeSkips.Swap(0)), s.cfg.FPS, s.sys.StatsInterval)
		s.encodeSum, s.encodeN = 0, 0
		s.adjustQuality(ack, float64(delivered)/seconds, encode, blocked, delay)
		// 静止后的第一次零帧率立即发。只有已确认且不再积压的画面才合并后续报告。
		// 仍逐秒调整画质，ping、输入和恢复活动后的首份统计不等这个间隔。
		idle := s.auto != nil && s.cfg.Codec == screen.CodecH264 && ack > 0 && ack == s.jpegSent.Load() &&
			frames == 0 && blocked == 0 && encode == 0 && len(s.video) == 0
		if !idle || idleTicks == 0 {
			stats := map[string]any{
				"type": "device_stats", "fps": int(math.Round(float64(frames) / seconds)),
				"kbps": int(math.Round(float64(bytes) * 8 / 1000 / seconds)), "encodeMs": math.Round(encode*10) / 10,
			}
			if s.cfg.Codec == screen.CodecH264 {
				stats["targetKbps"] = s.cfg.BitrateKbps
			}
			if s.auto != nil {
				stats["quality"] = string(s.auto.Profile().Quality)
			}
			s.send(stats)
		}
		if idle {
			idleTicks = (idleTicks + 1) % idleStatsTicks
		} else {
			idleTicks = 0
		}
		s.mu.Unlock()
	}
}

// clipboardLoop 每 500 毫秒看一次剪贴板的变化计数，变了且不是自己刚写的，就把文字发给控制端。
func (s *session2) clipboardLoop() {
	ticker := time.NewTicker(s.sys.ClipboardInterval)
	defer ticker.Stop()
	cb := s.sys.Clipboard
	wasOn := false
	var seen uint64
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-ticker.C:
		}
		s.mu.Lock()
		on, epoch := s.clipActive(), s.clipEpoch
		s.mu.Unlock()
		if !on {
			wasOn = false
			continue
		}
		count, err := cb.ChangeCount()
		if err != nil {
			continue
		}
		s.clipMu.Lock()
		if !wasOn || epoch != seen {
			// 刚打开同步：已经在剪贴板里的内容不发，只发之后的变化。
			wasOn, seen = true, epoch
			s.clipCount = count
			s.clipMu.Unlock()
			continue
		}
		if count == s.clipCount {
			s.clipMu.Unlock()
			continue
		}
		s.clipCount = count
		if count == s.clipSelf {
			s.clipMu.Unlock()
			continue // 控制端刚发来、我们写进去的
		}
		// 复制文件时剪贴板里还有文件名，先看文件。
		if s.readFiles() {
			s.clipMu.Unlock()
			continue
		}
		text, err := cb.Read()
		if err != nil || text.Count == s.clipSelf {
			s.clipMu.Unlock()
			continue
		}
		if !text.Concealed && text.Text == "" && s.readImage(epoch) {
			s.clipMu.Unlock()
			continue
		}
		var reason string
		switch {
		case text.Concealed:
			reason = "concealed"
		case len(text.Text) > MaxClipboardBytes:
			reason = "too_large"
		case text.Text == "" || text.Text == s.clipLast:
			s.clipMu.Unlock()
			continue
		}
		if reason != "" {
			s.clipMu.Unlock()
			s.mu.Lock()
			s.send(map[string]any{"type": "clipboard_state", "enabled": true, "reason": reason})
			s.mu.Unlock()
			continue
		}
		// Syncing may have been turned off (or the session downgraded) since this tick began.
		s.mu.Lock()
		still := s.clipActive() && s.clipEpoch == epoch
		s.mu.Unlock()
		if !still {
			s.clipMu.Unlock()
			wasOn = false
			continue
		}
		s.clipLast = text.Text
		s.stopImage()
		s.clipMu.Unlock()
		select {
		case <-s.clip:
		default:
		}
		s.clip <- []byte(text.Text)
		s.sys.Record(fmt.Sprintf("clipboard to controller: %d chars", utf8.RuneCountInString(text.Text)))
	}
}

// cursorLoop 轮询系统光标：形状变了（含刚开始的第一次）就把形状发给控制端。
// 只在控制模式下发；从控制降到查看后就再也不发（降级不可逆）。
func (s *session2) cursorLoop() {
	ticker := time.NewTicker(s.sys.CursorInterval)
	defer ticker.Stop()
	src := s.sys.Cursor
	var last uint64
	// sent 是本会话已经带过 PNG 的形状 id：重复的形状控制端按 id 用缓存的位图。
	sent := map[uint64]bool{}
	for {
		s.mu.Lock()
		on := s.active && s.canControl && !s.downgraded
		over := s.downgraded || !s.active
		s.mu.Unlock()
		if over {
			return
		}
		if on {
			s.pollCursor(src, &last, sent)
		}
		select {
		case <-s.ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (s *session2) pollCursor(src screen.CursorSource, last *uint64, sent map[uint64]bool) {
	shape, err := src.Current(*last)
	if err != nil || shape.ID == *last {
		return
	}
	*last = shape.ID
	id := fmt.Sprintf("%016x", shape.ID)
	msg := map[string]any{
		"type": "cursor", "id": id,
		"width": shape.Width, "height": shape.Height, "hotX": shape.HotX, "hotY": shape.HotY,
	}
	if !sent[shape.ID] && len(shape.PNG) > 0 {
		if base64.StdEncoding.EncodedLen(len(shape.PNG)) > maxCursorPNG {
			return // 位图太大：这个形状不发，控制端继续用上一个。
		}
		msg["png"] = base64.StdEncoding.EncodeToString(shape.PNG)
		sent[shape.ID] = true
	}
	data, err := json.Marshal(msg)
	if err != nil {
		return
	}
	// 发出前再确认一次还在控制：降级可能刚好发生在采样和发送之间。
	s.mu.Lock()
	if s.active && s.canControl && !s.downgraded && s.ctx.Err() == nil {
		s.enqueueControl(outgoingControl{data: data})
	}
	s.mu.Unlock()
}

// receiveClipboard 把控制端发来的文字写进本机剪贴板（只在控制模式且剪贴板开着时）。
func (s *session2) receiveClipboard(p []byte) error {
	if !utf8.Valid(p) {
		return &ProtocolError{"clipboard text is not UTF-8"}
	}
	s.mu.Lock()
	on := s.clipActive()
	s.mu.Unlock()
	if !on || len(p) == 0 {
		return nil
	}
	text := string(p)
	s.clipMu.Lock()
	count, err := s.sys.Clipboard.Write(text)
	if err == nil {
		s.clipSelf, s.clipCount, s.clipLast = count, count, text
	}
	s.clipMu.Unlock()
	if err != nil {
		s.mu.Lock()
		s.send(map[string]any{"type": "clipboard_state", "enabled": true, "reason": "write_failed"})
		s.mu.Unlock()
		return nil
	}
	s.sys.Record(fmt.Sprintf("clipboard from controller: %d chars", utf8.RuneCountInString(text)))
	return nil
}
