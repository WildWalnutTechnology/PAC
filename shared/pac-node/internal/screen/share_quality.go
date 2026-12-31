package screen

import (
	"math"
	"strconv"
	"strings"
)

// Viewport 是控制端显示画面的区域，单位为设备像素。零值表示不限制。
type Viewport struct {
	Width  int `json:"width"`
	Height int `json:"height"`
}

const MaxViewportEdge = 16384

func (v Viewport) Valid() bool {
	return v.Width > 0 && v.Width <= MaxViewportEdge && v.Height > 0 && v.Height <= MaxViewportEdge
}

func (v Viewport) String() string {
	return strconv.Itoa(v.Width) + "x" + strconv.Itoa(v.Height)
}

func ParseViewport(value string) (Viewport, bool) {
	width, height, ok := strings.Cut(value, "x")
	if !ok {
		return Viewport{}, false
	}
	w, errW := strconv.ParseUint(width, 10, 16)
	h, errH := strconv.ParseUint(height, 10, 16)
	v := Viewport{Width: int(w), Height: int(h)}
	return v, errW == nil && errH == nil && v.Valid()
}

// Quality 是远程屏幕会话协议 2 的画质档位（pac-node/docs/screen-protocol-v2.md 第 5 节）。
type Quality string

const (
	QualityAuto     Quality = "auto"
	QualitySmooth   Quality = "smooth"
	QualityBalanced Quality = "balanced"
	QualityHigh     Quality = "high"
	QualityOriginal Quality = "original"
)

// OriginalMaxEdge 是「原画」档的长边上限：屏幕像素，最多这么多。
const OriginalMaxEdge = 3840

// Profile 是一档的编码参数。
type Profile struct {
	Quality     Quality
	MaxEdge     int
	FPS         int
	JPEGQuality float64
	BitrateKbps int
}

// StreamLimits 中的零表示跟随档位。超出 60 帧的目标需由会话另行协商。
type StreamLimits struct {
	MaxEdge, FPS, BitrateKbps int
}

func (l StreamLimits) Valid() bool {
	return (l.MaxEdge == 0 || l.MaxEdge >= 640 && l.MaxEdge <= OriginalMaxEdge) &&
		(l.FPS == 0 || l.FPS >= 5 && l.FPS <= H264FPS || l.FPS == 90 || l.FPS == 120 || l.FPS == 144) &&
		(l.BitrateKbps == 0 || l.BitrateKbps >= 500 && l.BitrateKbps <= 24000)
}

func (l StreamLimits) edge(edge int) int {
	if l.MaxEdge > 0 {
		return min(edge, l.MaxEdge)
	}
	return edge
}

// Apply 先换算编码参数，再取上限，避免 H.264 的档位换算放大限制。
func (l StreamLimits) Apply(p Profile, codec VideoCodec) Profile {
	p = p.ForCodec(codec)
	p.MaxEdge = l.edge(p.MaxEdge)
	if l.FPS > 0 {
		p.FPS = min(p.FPS, l.FPS)
	}
	if l.BitrateKbps > 0 && codec == CodecH264 {
		p.BitrateKbps = min(p.BitrateKbps, l.BitrateKbps)
	}
	return p
}

var qualityProfiles = map[Quality]Profile{
	QualitySmooth:   {QualitySmooth, 1280, 30, 0.50, 2000},
	QualityBalanced: {QualityBalanced, 1600, 30, 0.62, 4000},
	QualityHigh:     {QualityHigh, 1920, 30, 0.75, 8000},
	QualityOriginal: {QualityOriginal, OriginalMaxEdge, 30, 0.85, 16000},
}

// ParseQuality 认契约里的五个档位名。
func ParseQuality(s string) (Quality, bool) {
	q := Quality(s)
	if q == QualityAuto {
		return q, true
	}
	_, ok := qualityProfiles[q]
	return q, ok
}

// ProfileFor 是固定档位的参数；auto 从 balanced 开始。
func ProfileFor(q Quality) Profile {
	if p, ok := qualityProfiles[q]; ok {
		return p
	}
	return qualityProfiles[QualityBalanced]
}

// FrameSize 把 w x h 等比缩到长边不超过 maxEdge（不放大），四舍五入，至少 1。
func FrameSize(w, h, maxEdge int) (int, int) {
	if w < 1 || h < 1 {
		return 1, 1
	}
	scale := 1.0
	if maxEdge > 0 {
		scale = math.Min(1, math.Min(float64(maxEdge)/float64(w), float64(maxEdge)/float64(h)))
	}
	return max(1, int(math.Round(float64(w)*scale))), max(1, int(math.Round(float64(h)*scale)))
}

// 「自动」档在这把梯子上移动：固定档之间先降质量再降分辨率，窄带时进一步降低帧率。
// 下标越大画质越好；从 balanced 开始。
var autoLadder = []Profile{
	// 自动档在窄带上仍报告 smooth，兼容只认识原有档名的控制端。
	{QualitySmooth, 640, 8, 0.28, 320},
	{QualitySmooth, 800, 10, 0.32, 500},
	{QualitySmooth, 960, 15, 0.38, 1000},
	{QualitySmooth, 1152, 20, 0.44, 1500},
	{QualitySmooth, 1280, 30, 0.50, 2000},
	{QualityBalanced, 1600, 30, 0.50, 3000},
	{QualityBalanced, 1600, 30, 0.62, 4000},
	{QualityHigh, 1920, 30, 0.62, 6000},
	{QualityHigh, 1920, 30, 0.75, 8000},
	{QualityOriginal, OriginalMaxEdge, 30, 0.75, 12000},
	{QualityOriginal, OriginalMaxEdge, 30, 0.85, 16000},
}

const (
	autoStart        = 6
	autoDownAfter    = 2  // 连续这么多秒有丢帧或解码、编码跟不上，降一级
	autoUpAfter      = 5  // 连续这么多秒顺畅，升一级
	autoRecoverAfter = 2  // 有绘制余量时，优先恢复帧率
	quickUpAfter     = 2  // 短往返线路上还没降过档时，尽快升到最清晰
	quickRTTMs       = 40 // 误升一级也能在几十毫秒内发现并退回
	narrowUpAfter    = 3  // 窄带启动后提高三倍码率，多核对一秒余量
	backlogHold      = 15 // 绘制确认积压后，多等一阵再试探可用带宽
	usableFraction   = 0.8
	// 同一级再次失败后，等这么多秒才重试，每次翻倍。稳住 stableAfter 秒后不再追究。
	retryFirst  = 30
	retryMax    = 300
	stableAfter = 60
	// 仅限制自动档在画面已足够大时继续加码率。12 Mbps 的 128 ms 约 192 kB。
	autoFlightBytes = 192_000
)

// AutoQuality 是「自动」档：每秒 Tick 一次，期间用 Observe* 喂控制端、ACO 和本机编码的统计。
// 不是并发安全的，由调用方加锁。
type AutoQuality struct {
	step        int
	top         int // 同时受传输路径和显示区域限制
	ceiling     int // 传输路径允许的最高档，不随窗口缩小而丢失
	codec       VideoCodec
	limits      StreamLimits
	viewEdge    int
	minRTTMs    float64
	badRun      int
	goodRun     int
	roomRun     int  // 连续有绘制余量的秒数，不跨空闲或普通顺畅帧累计
	bad         bool // 这一秒有丢帧或跟不上
	playing     bool // 这一秒控制端报告显示过画面
	decodeMs    float64
	encodeSum   float64
	encodeN     int
	backlogStep int
	hold        int
	headroom    bool
	slipped     bool // 本次会话降过档，之后按常规节奏试探
	probeFrom   int  // 没有经过逐级验证就升档时，出发的那一级
	encodeLate  bool // 编码器来不及，这一秒有画面没采成
	settledKbps float64
	stillRun    int // 静止画面已送达、线路有余量的连续秒数
	now, stay   int // 会话和当前这一级经过的秒数
	retry       []stepRetry
	narrowStart bool // 窄带启动，首次切换档位或编码后失效
}

// stepRetry 记一级的失败，避免在相邻两级间反复换尺寸：每次来回都要两张关键帧。
type stepRetry struct {
	failed   bool
	wait, at int
}

func (a *AutoQuality) noteFailure(step, least int) {
	r := &a.retry[step]
	if r.failed {
		r.wait = max(2*r.wait, retryFirst)
	}
	r.failed, r.wait = true, min(max(r.wait, least), retryMax)
	r.at = a.now + r.wait
}

// SetLimits 使自动档按实际编码的帧率和码率判断拥塞。
func (a *AutoQuality) SetLimits(limits StreamLimits) {
	if a.limits != limits {
		a.limits = limits
		a.goodRun, a.badRun, a.roomRun = 0, 0, 0
		clear(a.retry)
	}
}

func NewAutoQuality() *AutoQuality {
	top := len(autoLadder) - 1
	return &AutoQuality{step: autoStart, top: top, ceiling: top, backlogStep: -1, retry: make([]stepRetry, len(autoLadder))}
}

// NewAutoQualityUpTo 是封了顶的「自动」档：最高升到 ceiling 这一档，不再往上。画面要经过
// 中继时用它：中继上原画档的码率到得晚（docs/cloudflare-network.md 里有实测），升上去只会
// 因为拥塞再降回来。ceiling 不是固定档位时等于不封顶。
func NewAutoQualityUpTo(ceiling Quality) *AutoQuality {
	a := NewAutoQuality()
	for i, p := range autoLadder {
		if p.Quality == ceiling {
			a.top = i
		}
	}
	a.step = min(a.step, a.top)
	a.ceiling = a.top
	return a
}

// LimitViewport 按源画面适配窗口后的长边限制自动档。文字需要的余量高于
// 同尺寸普通视频，保留一档余量。放大窗口时仍按原来的升档节奏恢复。
func (a *AutoQuality) LimitViewport(codec VideoCodec, edge int) {
	if a.codec != codec {
		a.narrowStart = false
		clear(a.retry)
	}
	a.codec, a.top = codec, a.ceiling
	edge = a.limits.edge(edge)
	a.viewEdge = min(edge, OriginalMaxEdge)
	if codec != CodecH264 || edge <= 0 {
		return
	}
	var kbps int
	switch {
	case edge <= 1280:
		kbps = 6000
	case edge <= 1920:
		kbps = 12000
	case edge <= 2560:
		kbps = 18000
	default:
		return
	}
	for a.top > 0 && autoLadder[a.top].ForCodec(codec).BitrateKbps > kbps {
		a.top--
	}
	if a.step > a.top {
		a.step = a.top
		a.goodRun, a.badRun, a.roomRun = 0, 0, 0
	}
}

// StartAtView 让已知往返很短的直连从显示区域的尺寸开始，不必先看几秒缩小的画面。
// 往返短不代表带宽够，调用方要用随后的确认核对（LimitProbe）。先调用 LimitViewport。
func (a *AutoQuality) StartAtView() bool {
	from := a.step
	for a.codec == CodecH264 && a.step < a.top && a.belowView() {
		a.step++
	}
	a.probeFrom = from
	return a.step != from
}

func (a *AutoQuality) belowView() bool {
	return a.limits.Apply(a.Profile(), a.codec).MaxEdge < a.viewEdge
}

// LimitProbe 在升档后的画面到得太慢时，按测到的码率退回。一次停顿也会压低估算，
// 所以最多退到升档前的那一级，再低由持续的积压决定。
func (a *AutoQuality) LimitProbe(kbps float64) bool {
	return a.LimitStartupRate(max(kbps, float64(a.limits.Apply(autoLadder[a.probeFrom], a.codec).BitrateKbps)))
}

// ObserveMinRTT 使用近期的最小往返时间，让短暂抖动过去后仍能恢复画质。
func (a *AutoQuality) ObserveMinRTT(ms float64) { a.minRTTMs = ms }

func (a *AutoQuality) canIncrease() bool {
	if a.step >= a.top || a.now < a.retry[a.step+1].at {
		return false
	}
	if a.codec != CodecH264 || a.step < autoStart || a.minRTTMs <= 0 || a.viewEdge <= 0 {
		return true
	}
	// 优先恢复可见分辨率。再升档时估算一次往返在途的字节数，
	// 避免带宽骤降后长时间排空旧画面。单靠往返时间不主动降档。
	if a.belowView() {
		return true
	}
	next := a.limits.Apply(autoLadder[a.step+1], a.codec)
	return float64(next.BitrateKbps)*a.minRTTMs <= 8*autoFlightBytes
}

// Profile 是现在这一级的参数。Quality 是它所在的分辨率档。
func (a *AutoQuality) Profile() Profile {
	p := autoLadder[a.step]
	if a.narrowStart {
		// 保持 20 fps 档的分辨率，为点击反馈和关键帧留出带宽。
		p.BitrateKbps = 1000
	}
	return p
}

// ObserveStats 是控制端每秒一次的 stats：dropped 是这一秒丢掉的帧数，decodeMs 是平均解码耗时。
func (a *AutoQuality) ObserveStats(playing bool, dropped int, decodeMs float64) {
	a.playing = a.playing || playing
	a.decodeMs = max(a.decodeMs, decodeMs)
	a.ObserveDrops(dropped)
}

// ObserveDrops 记录设备发送队列或中转因拥塞丢弃的帧。
func (a *AutoQuality) ObserveDrops(dropped int) {
	if dropped > 0 {
		a.bad = true
	}
}

// ObserveBacklog 只在采集因队列或绘制窗口满而反复受阻时调用。按接收端能消化
// 的帧数估算可用码率。静止的画面即使每秒只发一帧，也不会触发这个判断。
func (a *AutoQuality) ObserveBacklog(codec VideoCodec, deliveredFPS float64) {
	p := a.limits.Apply(a.Profile(), codec)
	ratio := deliveredFPS / float64(p.FPS)
	if ratio > usableFraction {
		return
	}
	a.bad = true
	// 每秒按整帧计数。60 fps 档给半帧的舍入余量，最多占样本的 10%。
	if p.FPS == H264FPS && deliveredFPS >= 5 {
		ratio = (deliveredFPS + 0.5) / float64(p.FPS)
	}
	a.backlogStep = a.stepWithin(codec, ratio*float64(p.BitrateKbps))
}

// LimitStartupRate 在控制消息和绘制都积压时下调 H.264 启动档。
// 单次估计最多降到 20 fps，后续仍按实际积压情况降档。
func (a *AutoQuality) LimitStartupRate(kbps float64) bool {
	if a.codec != CodecH264 || kbps <= 0 || kbps >= usableFraction*float64(a.limits.Apply(a.Profile(), a.codec).BitrateKbps) {
		return false
	}
	step := a.stepWithin(a.codec, kbps)
	for step < a.step && autoLadder[step].FPS < 20 {
		step++
	}
	if step == a.step {
		return false
	}
	a.noteFailure(a.step, retryFirst)
	a.step, a.stay, a.hold, a.slipped = step, 0, backlogHold, true
	a.narrowStart = autoLadder[step].FPS == 20
	return true
}

func (a *AutoQuality) stepWithin(codec VideoCodec, budget float64) int {
	step := a.step
	for step > 0 {
		candidate := a.limits.Apply(autoLadder[step], codec)
		rate := float64(candidate.BitrateKbps)
		if rate <= budget {
			break
		}
		// H.264 从 60 直接降至 20 fps。能维持至少八成帧率时先试最低的 60 fps 档。
		if budget >= usableFraction*rate && candidate.FPS > 2*a.limits.Apply(autoLadder[step-1], codec).FPS {
			break
		}
		step--
	}
	return step
}

// ObserveEncode 是本机编一帧花的时间。
func (a *AutoQuality) ObserveEncode(ms float64) {
	a.encodeSum += ms
	a.encodeN++
}

// ObserveEncoderLate 表示编码器来不及：实际帧率不够，而且有新画面因此没采成。
// 硬件可以同时编两帧，单帧耗时超过帧间隔本身不说明跟不上。
func (a *AutoQuality) ObserveEncoderLate() { a.encodeLate = true }

// ObserveSettled 表示画面静止，最新一帧已经画出。kbps 是按最近确认算出的可用码率，
// 小到测不出排队时是正无穷。
func (a *AutoQuality) ObserveSettled(kbps float64) { a.settledKbps = kbps }

// ObserveHeadroom 表示帧率和绘制延迟都达标，即使异步编解码有多帧并行。
func (a *AutoQuality) ObserveHeadroom() { a.headroom = true }

// Tick 结束一秒，返回这一级是否变了。
func (a *AutoQuality) Tick() bool {
	// 取较慢环节，编解码可以并行。H.264 的实际 60 fps 每帧只有 16.7 ms。
	p := a.Profile()
	fps := a.limits.Apply(p, a.codec).FPS
	encode := a.encodeSum / float64(max(a.encodeN, 1))
	bad := a.bad || max(a.decodeMs, encode) > 1000/float64(min(p.FPS, fps))
	slow := a.decodeMs > 1000/float64(fps) || a.encodeLate
	settled := a.settledKbps
	a.encodeLate, a.settledKbps = false, 0
	a.now++
	if a.stay++; a.stay >= stableAfter {
		a.retry[a.step] = stepRetry{}
	}
	playing, backlog := a.playing, a.backlogStep
	if !bad && playing && !a.headroom && slow {
		// 轻度超时先降低同帧率下的编码负担。最低 60 fps 档停止升档，
		// 不因这一个信号跳到 20 fps，丢帧或明显跟不上时仍可继续降。
		if a.step > 0 && a.limits.Apply(autoLadder[a.step-1], a.codec).FPS == fps {
			bad = true
		} else {
			playing = false
			a.goodRun = 0
		}
	}
	headroom := a.headroom && p.FPS < 30
	a.headroom = false
	if headroom && playing && !bad {
		a.roomRun++
	} else {
		a.roomRun = 0
	}
	a.bad, a.playing, a.decodeMs, a.encodeSum, a.encodeN = false, false, 0, 0, 0
	a.backlogStep = -1
	if playing || bad || settled == 0 {
		a.stillRun = 0
	}
	switch {
	case bad:
		a.goodRun = 0
		a.badRun++
		if a.badRun >= autoDownAfter && a.step > 0 {
			a.narrowStart, a.slipped = false, true
			a.noteFailure(a.step, 0)
			a.stay = 0
			a.step--
			if backlog >= 0 {
				a.step = min(a.step, backlog)
				a.hold = backlogHold
			}
			a.badRun = 0
			return true
		}
	case playing:
		a.badRun = 0
		if a.hold > 0 {
			a.hold--
			if !headroom {
				a.goodRun = 0
				return false
			}
		}
		upAfter := autoUpAfter
		if a.roomRun >= autoRecoverAfter {
			upAfter = autoRecoverAfter
		}
		quick := a.quick()
		if quick {
			upAfter = quickUpAfter
		}
		a.goodRun++
		// 从窄带启动档升到 60 fps 要把码率提高到三倍。即使观察期已过，
		// 持续播放也只能证明当前码率可用，仍需连续测到绘制余量。
		if a.narrowStart && a.roomRun < narrowUpAfter {
			return false
		}
		if a.goodRun >= upAfter && a.canIncrease() {
			a.narrowStart = false
			// 提前恢复帧率，省下的观察时间留到提高分辨率和码率之前。
			if !quick {
				a.hold = min(backlogHold, a.hold+autoUpAfter-upAfter)
			}
			if a.roomRun >= autoRecoverAfter && a.codec == CodecH264 && a.Profile().FPS <= 15 && a.step+1 < a.top && a.now >= a.retry[a.step+2].at {
				a.step++
			}
			a.step++
			a.goodRun, a.roomRun, a.stay = 0, 0, 0
			return true
		}
	default:
		// 画面静止或没有统计：不知道传输是否顺畅，「连续有丢帧」断了，「连续顺畅」不往上记。
		a.badRun = 0
		return settled > 0 && a.climbStill(settled)
	}
	return false
}

// climbStill 让静止的画面也能升到看得见的分辨率。静止时几乎没有流量，说明不了带宽，
// 所以一次只升一级，用升档后那张关键帧的确认时间决定去留。只升分辨率，不加码率。
func (a *AutoQuality) climbStill(kbps float64) bool {
	if a.codec != CodecH264 || a.narrowStart || !a.belowView() || a.step >= a.top ||
		kbps < float64(a.limits.Apply(autoLadder[a.step+1], a.codec).BitrateKbps) {
		a.stillRun = 0
		return false
	}
	if a.hold > 0 {
		a.hold--
		return false
	}
	a.stillRun++
	after := autoUpAfter
	if a.quick() {
		after = quickUpAfter
	}
	if a.stillRun < after || !a.canIncrease() {
		return false
	}
	a.probeFrom = a.step
	a.step++
	a.goodRun, a.stillRun, a.stay = 0, 0, 0
	return true
}

// quick：短往返且还没降过档，误升一级也能很快发现。
func (a *AutoQuality) quick() bool {
	return a.codec == CodecH264 && !a.slipped && a.step >= autoStart && a.minRTTMs > 0 && a.minRTTMs <= quickRTTMs
}

// H.264 的常规档位：同一档在 H.264 下 60 帧、分辨率高一级、码率按 JPEG 档的 1.5 倍。硬件编码的耗时随像素数
// 增长（M4 上 4K 每帧约 17 毫秒，1080p 约 7 毫秒），两帧在途时 4K 仍能 60 帧。
const (
	H264FPS          = 60
	h264BitrateScale = 1.5
)

var h264Edges = map[int]int{1280: 1280, 1600: 1920, 1920: 2560}

// ForCodec 是这一档在给定编码下的参数；JPEG 原样返回。
func (p Profile) ForCodec(c VideoCodec) Profile {
	// 窄带级别的帧率和码率已经是目标上限，H.264 也不再放大。
	if c != CodecH264 || p.FPS < 30 {
		return p
	}
	if edge, ok := h264Edges[p.MaxEdge]; ok {
		p.MaxEdge = edge
	}
	p.FPS = H264FPS
	p.BitrateKbps = int(math.Round(float64(p.BitrateKbps) * h264BitrateScale))
	return p
}

// FitViewport 把编码尺寸再缩到控制端显示画面的区域之内（设备像素，不放大）：窗口多大就编多大，
// 不为看不到的像素花编码时间和码率。vw、vh 为 0 表示控制端没报。H.264 的宽高取偶数。
func FitViewport(w, h, vw, vh int, c VideoCodec) (int, int) {
	if vw > 0 && vh > 0 {
		scale := math.Min(1, math.Min(float64(vw)/float64(w), float64(vh)/float64(h)))
		w, h = max(1, int(math.Round(float64(w)*scale))), max(1, int(math.Round(float64(h)*scale)))
	}
	if c == CodecH264 {
		w, h = max(2, w&^1), max(2, h&^1)
	}
	return w, h
}
