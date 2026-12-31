package main

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"syscall"
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/direct"
	"github.com/wuzihuang/pac/pac-node/internal/folderdrive"
	"github.com/wuzihuang/pac/pac-node/internal/remotescreen"
	"github.com/wuzihuang/pac/pac-node/internal/screen"
	"github.com/wuzihuang/pac/pac-node/internal/sshd"
)

// shareArgs 是 `screen share` 的参数（pac-node/docs/screen-protocol-v2.md 第 2 节）。
type shareArgs struct {
	mode     string
	protocol int
	display  int
	quality  screen.Quality
	codec    screen.VideoCodec
	codecSet bool
	viewport screen.Viewport
	// window 不为空时只共享这一个窗口（id、程序名或别名），只在协议 2 下有意义。
	window string
	// takeover 为真时，已授权控制端可接管当前屏幕共享请求或会话，只在协议 2 下有意义。
	takeover bool
}

func (a shareArgs) control() bool { return a.mode == "control" }

// argv 是同一组参数的规范写法：转给桌面会话里的子进程时用它，不转原始参数。
func (a shareArgs) argv() []string {
	args := []string{"--mode", a.mode}
	if a.protocol == 2 {
		args = append(args, "--protocol", "2", "--display", strconv.Itoa(a.display),
			"--quality", string(a.quality))
		if a.codecSet {
			args = append(args, "--codec", a.codec.String())
		}
		if a.viewport.Valid() {
			args = append(args, "--viewport", a.viewport.String())
		}
		if a.window != "" {
			args = append(args, "--window", a.window)
		}
		if a.takeover {
			args = append(args, "--takeover")
		}
	}
	return args
}

// parseShareArgs 先校验语法。具体硬件能否编码，在控制端身份核验期间检查。
func parseShareArgs(args []string) (shareArgs, error) {
	fs := flag.NewFlagSet("screen share", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	mode := fs.String("mode", "control", "control 或 view；在被控设备上确认")
	protocol := fs.Int("protocol", 1, "1（NDJSON）或 2（二进制帧）")
	display := fs.Int("display", 1, "协议 2：第几块显示器，1 是主显示器")
	quality := fs.String("quality", "auto", "协议 2：auto、smooth、balanced、high、original")
	codec := fs.String("codec", "", "协议 2：jpeg 或 h264，默认是设备偏好的第一个")
	viewport := fs.String("viewport", "", "协议 2：初始画面区域，宽x高，单位为设备像素")
	window := fs.String("window", "", "协议 2：只共享一个窗口，写 screen windows 的 id、程序名，或 ios-simulator、android-emulator")
	takeover := fs.Bool("takeover", false, "协议 2：接管当前已存在的屏幕共享请求或会话")
	a := shareArgs{protocol: 1}
	if err := fs.Parse(args); err != nil {
		// 解析失败时也要知道用哪种格式报错。
		for i, arg := range args {
			if (arg == "--protocol" || arg == "-protocol") && i+1 < len(args) && args[i+1] == "2" ||
				arg == "--protocol=2" || arg == "-protocol=2" {
				a.protocol = 2
			}
		}
		return a, err
	}
	a.mode, a.protocol = *mode, *protocol
	if a.protocol != 1 && a.protocol != 2 {
		a.protocol = 1
		return a, errors.New("protocol must be 1 or 2")
	}
	if fs.NArg() != 0 || (a.mode != "view" && a.mode != "control") {
		return a, errors.New("mode must be view or control")
	}
	if a.protocol == 1 {
		return a, nil // 协议 1 没有这几个参数的概念：主显示器、固定画质、JPEG。
	}
	if *display < 1 {
		return a, errors.New("display must be 1 or more")
	}
	a.display = *display
	if *viewport != "" {
		v, ok := screen.ParseViewport(*viewport)
		if !ok {
			return a, errors.New("viewport must be WxH in device pixels")
		}
		a.viewport = v
	}
	if *window != "" {
		if !screen.ValidWindowQuery(*window) {
			return a, errors.New("window must be a window id or an app name")
		}
		a.window = *window
	}
	q, ok := screen.ParseQuality(*quality)
	if !ok {
		return a, errors.New("quality must be auto, smooth, balanced, high or original")
	}
	a.quality = q
	if *codec != "" {
		c, ok := screen.ParseCodec(*codec)
		if !ok {
			return a, errors.New("codec must be jpeg or h264")
		}
		a.codec, a.codecSet = c, true
	}
	a.takeover = *takeover
	return a, nil
}

func (a *shareArgs) selectCodec(codecs []screen.VideoCodec) error {
	if len(codecs) == 0 {
		return errors.New("this device cannot encode the screen")
	}
	if !a.codecSet {
		a.codec, a.codecSet = codecs[0], true
	} else if !containsCodec(codecs, a.codec) {
		return errors.New("codec must be one of " + joinCodecs(codecs))
	}
	return nil
}

func (a shareArgs) prepareShareOptions(peer string, codecs []screen.VideoCodec, resolve func(string) (screen.Window, error)) (remotescreen.Options, error) {
	var opts remotescreen.Options
	if runtime.GOOS == "windows" {
		a.dropMissingCodec(codecs)
	}
	if err := a.selectCodec(codecs); err != nil {
		return opts, err
	}
	if a.window != "" {
		if runtime.GOOS == "windows" {
			return opts, errors.New("这台设备不支持共享单个窗口。")
		}
		w, err := resolve(a.window)
		if err != nil {
			return opts, err
		}
		opts.Window = w.ID
	}
	opts.Peer, opts.Control, opts.Display = peer, a.control(), a.display
	opts.Quality, opts.Codec, opts.Viewport = a.quality, a.codec, a.viewport
	return opts, nil
}

// Retry only for a Windows takeover that could use H.264. A retry is not proof of support.
func (a shareArgs) h264MayReturn(win, pendingTakeover bool, codecs []screen.VideoCodec) bool {
	return win && pendingTakeover && !containsCodec(codecs, screen.CodecH264) &&
		(!a.codecSet || a.codec == screen.CodecH264)
}

// checkTakeover finds what would stop the new session while the old one can still continue.
// The messages match the ones the platform reports once sharing starts.
func checkTakeover(opts remotescreen.Options, permissions screen.Permissions, displays func() ([]screen.Display, error)) error {
	if runtime.GOOS == "darwin" {
		if !permissions.ScreenRecording {
			return errors.New("屏幕录制权限未开启。请在这台 Mac 的 PAC 中查看可用的共享方式。")
		}
		if opts.Control && !permissions.Accessibility {
			return errors.New("辅助功能权限未开启，当前无法使用远程键鼠。")
		}
	}
	list, err := displays()
	if err != nil || opts.Window != 0 {
		return err
	}
	_, err = screen.PickDisplay(list, opts.Display)
	return err
}

// 只探测编码器，不接触屏幕。取消、身份核验失败时，探测完成后也能自行退出。
func startCodecProbe(probe func() []screen.VideoCodec) <-chan []screen.VideoCodec {
	result := make(chan []screen.VideoCodec, 1)
	go func() { result <- probe() }()
	return result
}

func containsCodec(codecs []screen.VideoCodec, c screen.VideoCodec) bool {
	for _, x := range codecs {
		if x == c {
			return true
		}
	}
	return false
}

func joinCodecs(codecs []screen.VideoCodec) string {
	out := ""
	for i, name := range screen.CodecNames(codecs) {
		if i > 0 {
			out += ", "
		}
		out += name
	}
	return out
}

// shareStateDir 是节点状态目录（ssh.json、screen.json 所在的目录）。PAC_NODE_SCREEN_FILE 由节点自带的
// SSH 服务端放在每条命令环境的最后，对端改不掉。
func shareStateDir() string {
	if file := os.Getenv(envScreenFile); file != "" && filepath.IsAbs(file) {
		return filepath.Dir(file)
	}
	return ""
}

// clipboardDir 是控制端粘贴来的文件暂存处，由会话自己清理。
func clipboardDir() string {
	base, err := os.UserCacheDir()
	if err != nil {
		return ""
	}
	return filepath.Join(base, "PAC", "clipboard")
}

// SSH sessions can also start with d: their IDs are eight hex digits plus ".N".
func directScreenSession(id string) bool {
	if len(id) != 9 || id[0] != 'd' {
		return false
	}
	_, err := strconv.ParseUint(id[1:], 16, 32)
	return err == nil
}

// Optional desktop transport. Its issuer is reachable only after controller
// proof, via the direct listener or an explicit local lab configuration.
var openScreenRTC func(context.Context) (*remotescreen.H264Transport, func() error, error)

// Apply this after selecting the platform backend so it cannot replace the identity.
func bindScreenShareIdentity(sys *remotescreen.System2, identity screen.ShareIdentity) {
	runShare := sys.Share
	sys.Share = func(ctx context.Context, s screen.ShareSession) error {
		s.Identity = identity
		return runShare(ctx, s)
	}
}

func cmdScreenShare(parent context.Context, args []string) int {
	a, err := parseShareArgs(args)
	fail := func(err error) int {
		if a.protocol == 2 {
			remotescreen.WriteError2(os.Stdout, err)
		} else {
			remotescreen.WriteError(os.Stdout, err)
		}
		return 1
	}
	if err != nil {
		return fail(err)
	}
	peer, session := os.Getenv(sshd.EnvPeer), os.Getenv(sshd.EnvSession)
	if peer == "" || session == "" {
		return fail(errors.New("请从已连接的 PAC 设备列表发起屏幕共享。"))
	}
	win := runtime.GOOS == "windows"
	if !screen.Supported() || (win && (a.protocol != 2 || configureWindowsShare == nil || os.Getenv(sshd.EnvWindowsShare) != "1")) {
		return fail(errors.New("这台设备不支持实时屏幕共享。"))
	}
	fingerprint := os.Getenv(sshd.EnvPeerFingerprint)
	key, target := os.Getenv(screen.ControllerKeyEnv), os.Getenv(screen.TargetDeviceEnv)
	config := os.Getenv(envScreenFile)
	if win {
		target, err = windowsShareTarget(config, session, target, fingerprint)
		if err != nil {
			return fail(err)
		}
	}
	stateDir := shareStateDir()
	storeAvailable := false
	if !win {
		screen.SetShareGrantDir(stateDir)
		storeAvailable = screen.ShareStoreAvailable()
	}
	log := &sshd.ActivityLog{Path: os.Getenv(envScreenLog)}
	record := func(command string) {
		log.Write(sshd.Event{Event: "screen", Session: session, Peer: peer, Command: command})
	}
	input := bufio.NewReaderSize(os.Stdin, 4096)
	var controller string
	var proofRTT time.Duration
	// Controller proof runs once, including for pending takeovers.
	prove := func(proofCtx context.Context) error {
		if (!storeAvailable && !win) || key == "" {
			return nil
		}
		if !win {
			target = shareTarget(stateDir, target, fingerprint)
		}
		var perr error
		if a.protocol == 2 {
			start := time.Now()
			controller, perr = remotescreen.ControllerProof2(proofCtx, input, os.Stdout, key, a.mode, target)
			proofRTT = time.Since(start)
		} else {
			controller, perr = remotescreen.ControllerProof(proofCtx, input, os.Stdout, key, a.mode, target)
		}

		return perr
	}
	lockHandedOff := false
	// Deferred before the slot, so this runs after the slot is free for the replacement.
	defer func() {
		if lockHandedOff {
			if err := settleShareLock(shareLockWait, screen.LockScreen); err != nil {
				record("lock at the end failed")
			}
		}
	}()
	slot, err := claimShareSlot(parent, a.protocol == 2 && !a.control() && !a.takeover)
	ctx := parent
	if err == nil {
		defer slot.close()
		ctx = slot.Context
	} else if !a.takeover || a.protocol != 2 || !errors.Is(err, errShareBusy) {
		return fail(err)
	} else if key == "" {
		return fail(screen.ErrShareTakeoverDenied)
	}
	// A busy target keeps its current session until protocol 2 setup succeeds.
	pendingTakeover := slot == nil
	var probing <-chan []screen.VideoCodec
	var jpeg444, hevc, hevc444, av1, hdr, highFPS func() bool
	if a.protocol == 2 {
		probing = startCodecProbe(screen.ShareCodecs)
		hevc = screen.StartHEVCProbe()
		if a.window == "" {
			hdr = screen.StartHDRProbe()
		}
		// The current session holds an encoder. Leave the optional modes until it has ended.
		if win && startWindowsVideoProbes != nil && !pendingTakeover {
			hevc, av1, highFPS = startWindowsVideoProbes(directScreenSession(session))
		}
		if directScreenSession(session) {
			jpeg444 = screen.StartJPEG444Probe()
			hevc444 = screen.StartHEVC444Probe()
		}
	}
	record("share requested: " + a.mode)

	// 记住控制端：存在节点状态目录里的文件。
	if err := prove(ctx); err != nil {
		if errors.Is(err, context.Canceled) {
			if cause := context.Cause(ctx); cause != nil && !errors.Is(cause, context.Canceled) {
				return fail(cause)
			}
			return 0
		}
		return fail(err)
	}
	identity := screen.ShareIdentity{Controller: controller, PeerFingerprint: fingerprint, Target: target, StoreUnavailable: key != "" && !storeAvailable, ScreenConfigPath: config}
	binding := identity.SessionBinding()
	if pendingTakeover {
		if !screen.CanTakeoverShare(identity, a.control()) {
			return fail(screen.ErrShareTakeoverDenied)
		}
	} else if err := slot.bind(binding); err != nil {
		return fail(err)
	}
	onReady := func(mode string) { record("share approved: " + mode) }
	if a.protocol == 2 {
		clipboard, _ := screen.SystemClipboard()
		cursor, _ := screen.SystemCursor()
		var codecs []screen.VideoCodec
		select {
		case <-ctx.Done():
			if cause := context.Cause(ctx); cause != nil && !errors.Is(cause, context.Canceled) {
				return fail(cause)
			}
			return 0
		case codecs = <-probing:
		}
		var opts remotescreen.Options
		opts, err = a.prepareShareOptions(peer, codecs, shareWindow)
		if err != nil {
			return fail(err)
		}
		sys := remotescreen.System2{
			SideView: func() bool { return slot.publish(binding) },
			JPEG444:  jpeg444,
			HEVC:     hevc,
			AV1:      av1,
			HDR:      hdr,
			HighFPS:  highFPS,
			HEVC444:  hevc444,
			Share:    screen.DefaultShareBackend.RunShare,
			Displays: screen.Displays, Post: screen.Post, Clipboard: clipboard, Cursor: cursor, Codecs: codecs,
			PreciseScroll: runtime.GOOS == "darwin",
			OnReady:       onReady, Record: record,
			ClipboardDir: clipboardDir(),
			Mute:         screen.NewHostMute(), Virtual: screen.NewVirtualDisplays(),
		}
		if controller != "" && a.control() && a.window == "" {
			sys.Mount = folderdrive.SystemMount()
			if directScreenSession(session) {
				sys.Unlock = screen.NewDesktopUnlock(identity)
			}
		}
		if screen.LockAvailable() {
			sys.Lock = screen.LockScreen
			sys.HandOffLock = func() error {
				if err := handOffShareLock(); err != nil {
					return err
				}
				// The controller hangs up on share_replaced. Stay until the promise is settled.
				signal.Ignore(syscall.SIGHUP)
				lockHandedOff = true
				return nil
			}
		}
		if win {
			configureWindowsShare(&sys, func() error {
				_, err := windowsShareTarget(config, session, target, fingerprint)
				return err
			})
		}
		bindScreenShareIdentity(&sys, identity)
		if opts.Window != 0 {
			sys.Window = findWindow
			sys.Raise = func(w screen.Window) error { _, err := screen.FocusWindow(w); return err }
		}
		if directScreenSession(session) {
			opts.Direct = true
			opts.InitialFrameAck = os.Getenv(direct.EnvInitialFrameAck) == "1"
			opts.ProofRTT = proofRTT
			opts.HighFPS = runtime.GOOS == "darwin" || (win && highFPS != nil)
			opts.Microphone = (runtime.GOOS == "darwin" || win) && opts.Control
			viewer := os.Getenv(direct.EnvVolcRTC)
			if openScreenRTC != nil && (viewer == "1" || viewer == direct.VolcInputCapable) {
				// Retry a transient probe failure while the previous session still owns
				// the slot. A failed accelerated connection must not evict its viewer.
				if a.h264MayReturn(win, pendingTakeover, codecs) {
					select {
					case <-ctx.Done():
						return 0
					case codecs = <-startCodecProbe(screen.ShareCodecs):
						if again, err := a.prepareShareOptions(peer, codecs, shareWindow); err == nil {
							opts.Codec, sys.Codecs = again.Codec, codecs
						}
					}
				}
				if controller == "" || opts.Quality != screen.QualityHigh || opts.Codec != screen.CodecH264 || opts.Window != 0 {
					return fail(errors.New("全球加速暂不可用。"))
				}
				video, closeVideo, err := openScreenRTC(ctx)
				if err != nil {
					return fail(err)
				}
				if video != nil {
					defer closeVideo()
					if video.InputOnly {
						// Never send a private grant to a legacy viewer which
						// cannot consume this handoff outside its renderer.
						if viewer == direct.VolcInputCapable && opts.Control {
							sys.ExternalH264 = video
							record("screen video transport: PAC; optional RTC input")
						}
					} else {
						sys.ExternalH264 = video
						record("screen video transport: VolcEngine RTC")
					}
				}
			}
		} else {
			opts.AutoCeiling = screen.QualityHigh
		}
		if pendingTakeover {
			if parent.Err() != nil {
				return 0
			}
			if opts.Window == 0 {
				screen.PrepareShareDisplay(identity, opts.Control)
			}
			if err := checkTakeover(opts, screen.Check(), screen.Displays); err != nil {
				return fail(err)
			}
			// Permission can change while codecs, the window and RTC are prepared.
			if !screen.CanTakeoverShare(identity, a.control()) {
				return fail(screen.ErrShareTakeoverDenied)
			}
			record("share takeover requested: " + a.mode)
			slot, err = claimShareSlotTakeover(parent)
			if err != nil {
				if sys.Lock != nil && takeShareLock() {
					_ = sys.Lock()
				}
				return fail(err)
			}
			defer slot.close()
			ctx = slot.Context
		}
		// Accept the old session's promise before anything else can fail or wait.
		if sys.Lock != nil && slot.primaryHolder() {
			opts.InheritedLock = takeShareLock()
		}
		if pendingTakeover && win {
			if startWindowsVideoProbes != nil {
				sys.HEVC, sys.AV1, sys.HighFPS = startWindowsVideoProbes(opts.Direct)
				opts.HighFPS = opts.Direct && sys.HighFPS != nil
			}
			// The first probe ran beside the old session, which may have used the last encoder.
			if sys.ExternalH264 == nil && !containsCodec(codecs, screen.CodecH264) {
				select {
				case <-ctx.Done(): // Run2 reports why.
				case codecs = <-startCodecProbe(screen.ShareCodecs):
					if again, err := a.prepareShareOptions(peer, codecs, shareWindow); err == nil {
						opts.Codec, sys.Codecs = again.Codec, codecs
					}
				}
			}
		}
		// Protocol 2 selects a display before starting the native sharing session.
		if opts.Window == 0 && ctx.Err() == nil {
			screen.PrepareShareDisplay(identity, opts.Control)
		}
		err = remotescreen.Run2(ctx, input, os.Stdout, opts, sys)
	} else {
		sys := remotescreen.System{
			Share: func(ctx context.Context, peer string, control bool, ready func(bool), frame func([]byte), stop func()) error {
				return screen.RunBoundShare(ctx, peer, control, identity, ready, frame, stop)
			},
			Display: func() (screen.Display, error) {
				displays, err := screen.Displays()
				if err != nil {
					return screen.Display{}, err
				}
				return screen.PickDisplay(displays, 1)
			},
			Post:    screen.Post,
			OnReady: onReady,
		}
		err = remotescreen.Run(ctx, input, os.Stdout, peer, a.control(), sys)
	}
	record("share ended")
	if err != nil {
		return 1
	}
	return 0
}

// shareWindow 找到 --window 指的那个窗口（最前面的优先）。
func shareWindow(query string) (screen.Window, error) {
	windows, err := screen.ListWindows()
	if err != nil {
		return screen.Window{}, err
	}
	return screen.MatchWindow(windows, query)
}

// findWindow 读共享中的窗口此刻的位置。
func findWindow(id uint32) (screen.Window, error) {
	return shareWindow(strconv.FormatUint(uint64(id), 10))
}
