package main

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"flag"
	"fmt"
	"image"
	"io"
	"math"
	"net/http"
	"os"
	"os/exec"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/remotescreen"
	"github.com/wuzihuang/pac/pac-node/internal/screen"
	"github.com/wuzihuang/pac/pac-node/internal/sshd"
	"github.com/wuzihuang/pac/pac-node/internal/version"
)

// 经 pac-node 自带的 SSH 进来的命令带着这几个环境变量（见 cmdUp 和 sshd 的会话）。
const (
	envNodeBin    = "PAC_NODE_BIN"
	envScreenFile = "PAC_NODE_SCREEN_FILE"
	envScreenLog  = "PAC_NODE_SCREEN_LOG"
	// envDirectPort 由设备间直连的监听设置（契约第 6 节）；非空时 `screen info` 报 share.direct。
	envDirectPort = "PAC_NODE_DIRECT_PORT"
)

var screenUsage = strings.ReplaceAll(`用法：
  pac-node screen info [--wait-unlock]                     显示器、开关和系统许可的状态（JSON）；可被动等待 Mac 解锁，最多 45 秒
  pac-node screen snapshot [--display N] [--max-width W] [--format jpeg|png] [--region x,y,w,h] (--json | --out FILE | --out -)
  pac-node screen input    [--display N] [--max-width W] [--dry-run | --view VIEW --since MS | --snapshot --view VIEW [--since MS] [--out -]]     动作从 stdin 读（JSON 数组，或 {"actions":[…]}）
  pac-node screen windows  [--max-width W] [--focus ID]                列出可见窗口；--focus 把它提到最前
  pac-node screen clipboard get | set                      读剪贴板的文字；set 从 stdin 读文字（最多 1 MiB）
  pac-node screen share [--mode control|view] [--protocol 1|2] [--display N] [--quality auto|smooth|balanced|high|original] [--codec jpeg|h264] [--viewport WxH] [--window ID|APP|ios-simulator|android-emulator]
                                                         经设备 SSH 请求本机授权的一次实时共享会话
  pac-node screen grants [--revoke ID]                     记住的控制端（App 自带的节点存在状态目录里）
  pac-node screen permissions                             显示系统许可的当前状态

坐标是截图的像素：input 用和 snapshot 相同的 --display、--max-width，图上的 (x, y) 就是点的位置。
--view 和 --since 校验之前的整屏截图和人是否已经接管；只有显式传 --snapshot 才会在操作后截图。
--region 只截其中一块（同一套坐标），按屏幕的原始像素输出（宽不超过 --max-width），用来看清小字。
windows 的 bounds 也是这套坐标（窗口所在的那块显示器）。本机有人在用键鼠时，带 --view 的输入立即停止。
不带 --view 的输入和 windows --focus 最多等 3 秒，还在用就回 user_active。
开关文件和活动记录取自 --config、--log，默认是环境变量 PAC_NODE_SCREEN_FILE、PAC_NODE_SCREEN_LOG。
`, "pac-node", version.CommandName)

// screenSystem 是这台机器的屏幕和键鼠；测试里换成替身。
type screenSystem struct {
	windowsDesktop bool
	shareDesktop   func() bool
	desktopState   func() string
	supported      func() bool
	displays       func() ([]screen.Display, error)
	check          func() screen.Permissions
	request        func(string)
	checkDisplay   func(screen.Display, bool) error
	capture        func(screen.Display) (image.Image, error)
	captureJPEG    func(screen.Display, screen.Space) ([]byte, error)
	// thumbnail is nil where the picture after an input does not wait for the screen.
	thumbnail    func(screen.Display) (screen.Thumbnail, error)
	post         func(screen.Event) error
	releaseInput func(screen.Event) error
	notify       func(title, body string)
	unsupported  func() error
	codecs       func() []screen.VideoCodec
	clipboard    func() (screen.Clipboard, error)
	windows      func() ([]screen.Window, error)
	focus        func(screen.Window) (bool, error)
	// sinceInput 是距本机最近一次真实键鼠输入过了多久；sleep 是等待（测试里推进假时钟）。
	sinceInput func() (time.Duration, error)
	// inputCounts is nil where the system does not count events by kind.
	inputCounts func() screen.InputCounts
	sleep       func(time.Duration)
}

func realScreenSystem() screenSystem {
	return screenSystem{
		windowsDesktop: runtime.GOOS == "windows",
		shareDesktop:   screen.ShareGraphicSession,
		desktopState:   screen.DesktopState,
		supported:      screen.Supported, displays: screen.Displays, check: screen.Check, checkDisplay: screen.CheckAgentInputDisplay,
		request: screen.RequestPermission,
		capture: screen.Capture, captureJPEG: screen.CaptureJPEG, thumbnail: screen.CaptureThumbnail,
		post: screen.Post, releaseInput: screen.ReleaseAgentInput, notify: screen.Notify,
		unsupported: func() error { _, err := screen.Displays(); return err },
		codecs:      screen.ShareCodecs, clipboard: screen.SystemClipboard,
		windows: screen.ListWindows, focus: screen.FocusWindow, sinceInput: screen.SinceUserInput, inputCounts: screen.CountInput, sleep: time.Sleep,
	}
}

// screenCmd 是一次 `pac-node screen …`：开关文件、活动记录、是谁在用。
type screenCmd struct {
	sys           screenSystem
	config        string
	log           *sshd.ActivityLog
	peer          string
	session       string
	binary        string
	stdin         io.Reader
	stdout        io.Writer
	stderr        io.Writer
	now           func() time.Time
	releaseScreen func()
	watch         inputWatch // Of the current input batch.
}

func cmdScreen(ctx context.Context, args []string) int {
	// App 管理的 Mac 上由 Pac 执行，系统许可记在 Pac 名下（见 screen_host.go）。
	if code, handled := screenViaApp(ctx, args); handled {
		return code
	}
	if len(args) > 0 && args[0] == "share" {
		return cmdScreenShare(ctx, args[1:])
	}
	if len(args) == 1 && windowsVideoProbes[args[0]] != nil {
		if err := windowsVideoProbes[args[0]](); err != nil {
			fmt.Println(err)
			return 1
		}
		fmt.Println("ok")
		return 0
	}
	exe, _ := os.Executable()
	c := &screenCmd{
		sys: realScreenSystem(), log: &sshd.ActivityLog{},
		peer: os.Getenv(sshd.EnvPeer), session: os.Getenv(sshd.EnvSession), binary: exe,
		stdin: os.Stdin, stdout: os.Stdout, stderr: os.Stderr, now: time.Now,
	}
	return c.run(args)
}

// run 执行子命令，把结果作为一行 JSON 写到 stdout；出错时是 {"ok":false,"error":code,"message":…}，退出码 1。
func (c *screenCmd) run(args []string) int {
	defer func() {
		if c.releaseScreen != nil {
			c.releaseScreen()
			c.releaseScreen = nil
		}
	}()
	if len(args) == 0 {
		fmt.Fprint(c.stderr, screenUsage)
		return 2
	}
	command, rest := args[0], args[1:]
	fs := flag.NewFlagSet("screen "+command, flag.ContinueOnError)
	fs.SetOutput(c.stderr)
	fs.StringVar(&c.config, "config", os.Getenv(envScreenFile), "开关文件 screen.json（App 写）；没有就是关")
	fs.StringVar(&c.log.Path, "log", os.Getenv(envScreenLog), "活动记录（和 SSH 的活动记录是同一个文件）")
	display := fs.Int("display", 1, "第几块显示器，1 是主显示器")
	maxWidth := fs.Int("max-width", screen.DefaultMaxWidth, "截图最宽多少像素；input 要用和截图时相同的值")
	format := fs.String("format", "jpeg", "jpeg 或 png")
	out := fs.String("out", "", "图片写到这个文件；- 是 stdout（这时说明写到 stderr）")
	asJSON := fs.Bool("json", false, "图片以 base64 放在结果 JSON 的 data 里")
	dryRun := fs.Bool("dry-run", false, "只打印会发出的事件，不发")
	after := fs.Bool("snapshot", false, "input：操作后返回同一显示器的新截图")
	view := fs.String("view", "", "input：上次整屏截图的 inputView")
	since := fs.Int64("since", 0, "input：上次整屏截图的 inputAt（设备本地毫秒）")
	waitForUnlock := fs.Bool("wait-unlock", false, "info：等待 Mac 桌面解锁，最多 45 秒")
	request := fs.Bool("request", false, "由本机 PAC 申请系统许可")
	only := fs.String("only", "", "accessibility 或 screen-recording")
	region := fs.String("region", "", "snapshot：只截 x,y,w,h 这一块（截图像素坐标）")
	focus := fs.Int64("focus", -1, "windows：把这个窗口提到最前")
	revoke := fs.String("revoke", "", "grants：撤销这条授权")
	if err := fs.Parse(rest); err != nil {
		return 2
	}
	// clipboard 有一个子命令（get、set），参数可以在它前面也可以在后面。
	sub := ""
	if command == "clipboard" {
		if fs.NArg() == 0 {
			fmt.Fprint(c.stderr, screenUsage)
			return 2
		}
		sub = fs.Arg(0)
		if err := fs.Parse(fs.Args()[1:]); err != nil {
			return 2
		}
	}
	if fs.NArg() != 0 {
		fmt.Fprintf(c.stderr, "unexpected arguments %q\n\n%s", fs.Args(), screenUsage)
		return 2
	}
	var result map[string]any
	var err error
	switch command {
	case "info":
		if *waitForUnlock {
			c.waitForUnlock()
		}
		result = c.info()
	case "permissions":
		if *request {
			if err = c.requestPermission(*only); err != nil {
				break
			}
		}
		result = c.info()
	case "snapshot":
		result, err = c.snapshot(*display, *maxWidth, *format, *out, *asJSON, *region)
	case "input":
		if *out != "" && (*out != "-" || !*after || *asJSON) {
			err = screen.Errorf(screen.CodeInvalid, "input --out - requires --snapshot without --json")
			break
		}
		// An empty fingerprint or zero timestamp must not silently select legacy input.
		var hasView, hasSince bool
		fs.Visit(func(f *flag.Flag) {
			switch f.Name {
			case "view":
				hasView = true
			case "since":
				hasSince = true
			}
		})
		legacy := !*after && !hasView && !hasSince
		checked := *view != "" && !*dryRun && (*since > 0 || *after && !hasSince)
		if !legacy && !checked {
			err = screen.Errorf(screen.CodeInvalid, "use --view VIEW --since MS for checked input, or --snapshot --view VIEW [--since MS] for a confirmation image, without --dry-run")
			break
		}
		result, err = c.input(*display, *maxWidth, *dryRun, *after, *view, *since)
		if err == nil && *after {
			// Input is complete even if the screen is locked or revoked before capture.
			shot, captureErr := c.snapshot(*display, *maxWidth, "jpeg", *out, *out == "", "")
			if captureErr != nil {
				result["snapshotError"] = screen.CodeOf(captureErr)
			} else {
				result["snapshot"] = shot
			}
		}
		if err == nil && checked && c.takenOver() {
			result["userActive"] = true
		}
	case "windows":
		result, err = c.windowList(*maxWidth, *focus)
	case "clipboard":
		switch sub {
		case "get":
			result, err = c.clipboardGet()
		case "set":
			result, err = c.clipboardSet()
		default:
			fmt.Fprintf(c.stderr, "unknown clipboard command %q\n\n%s", sub, screenUsage)
			return 2
		}
	case "grants":
		result, err = c.grants(*revoke)
	default:
		fmt.Fprintf(c.stderr, "unknown screen command %q\n\n%s", command, screenUsage)
		return 2
	}
	enc := json.NewEncoder(c.stdout)
	if *out == "-" && err == nil {
		enc = json.NewEncoder(c.stderr)
	}
	enc.SetEscapeHTML(false)
	if err != nil {
		failure := map[string]any{"ok": false, "error": screen.CodeOf(err), "message": err.Error()}
		if e, ok := err.(*screen.Error); ok && e.Code == screen.CodePartialInput {
			failure["reason"], failure["completedActions"] = e.Reason, e.Completed
			if e.ReleaseIncomplete {
				failure["releaseIncomplete"] = true
			}
		}
		enc.Encode(failure)
		fmt.Fprintln(c.stderr, version.CommandName+": screen:", err)
		return 1
	}
	result["ok"] = true
	enc.Encode(result)
	return 0
}

// Poll only cheap, passive checks on the device. The final info call re-reads the
// permissions, displays and codecs once, including on timeout or revocation.
func (c *screenCmd) waitForUnlock() {
	if !c.sys.supported() || c.sys.desktopState == nil {
		return
	}
	until := c.now().Add(45 * time.Second)
	for c.now().Before(until) && screen.RequireOn(c.config) == nil {
		permissions := c.sys.check()
		if !permissions.ScreenRecording || !permissions.Accessibility {
			return
		}
		switch c.sys.desktopState() {
		case "asleep", "locked":
			c.sys.sleep(500 * time.Millisecond)
		default:
			return
		}
	}
}

// Only the local App's screen host can prompt. Status polling, SSH commands
// and the standalone node must never register a different macOS client.
func (c *screenCmd) requestPermission(name string) error {
	if c.peer != "" || c.session != "" || os.Getenv(envScreenHosted) != "1" || !c.sys.supported() {
		return screen.Errorf(screen.CodeUnsupported, "Manage screen sharing in PAC on this Mac.")
	}
	if name != "accessibility" && name != "screen-recording" {
		return screen.Errorf(screen.CodeInvalid, "Unknown screen permission.")
	}
	cfg, err := screen.LoadConfig(c.config)
	if err != nil || !cfg.Enabled {
		return screen.Errorf(screen.CodeOff, "Screen control is disabled.")
	}
	p := c.sys.check()
	if (name == "accessibility" && !p.Accessibility) || (name == "screen-recording" && !p.ScreenRecording) {
		c.sys.request(name)
	}
	return nil
}

func (c *screenCmd) info() map[string]any {
	cfg, _ := screen.LoadConfig(c.config)
	result := map[string]any{
		"supported": c.sys.supported(), "platform": runtime.GOOS, "version": version.Version,
		"binary": c.binary, "enabled": cfg.Enabled, "defaultMaxWidth": screen.DefaultMaxWidth,
		"permissions": screen.Permissions{}, "displays": []screen.Display{},
	}
	if !c.sys.supported() {
		result["message"] = c.sys.unsupported().Error()
		return result
	}
	var probing <-chan []screen.VideoCodec
	if !c.sys.windowsDesktop {
		probing = startCodecProbe(c.sys.codecs)
	}
	permissions := c.sys.check()
	result["permissions"] = permissions
	if cfg.Enabled && permissions.ScreenRecording && permissions.Accessibility && c.sys.desktopState != nil {
		if state := c.sys.desktopState(); state != "" {
			result["desktopState"] = state
		}
	}
	displays, err := c.sys.displays()
	if err == nil {
		result["displays"] = displays
	} else {
		result["message"] = err.Error()
	}
	// 实时共享的能力（契约第 1 节）。老节点没有这个字段，即只会协议 1。
	if c.sys.windowsDesktop {
		if !cfg.Enabled || !permissions.ScreenRecording || !permissions.Accessibility || len(displays) == 0 ||
			c.sys.shareDesktop == nil || !c.sys.shareDesktop() {
			result["share"] = map[string]any{"supported": false, "direct": false}
			return result
		}
		probing = startCodecProbe(c.sys.codecs)
	}
	clipboard := false
	if cb, err := c.sys.clipboard(); err == nil && cb != nil {
		clipboard = true
	}
	share := map[string]any{
		"protocol": 2, "codecs": screen.CodecNames(<-probing), "clipboard": clipboard,
		"direct": os.Getenv(envDirectPort) != "", "displays": remotescreen.ShareDisplays(displays), "initialViewport": true,
	}
	if runtime.GOOS == "darwin" {
		// `screen share --window`：只共享一个窗口（模拟器、某个 App）。
		share["window"] = true
	}
	result["share"] = share
	return result
}

func (c *screenCmd) record(command string, err error) {
	e := sshd.Event{Event: "screen", Session: c.session, Peer: c.peer, Command: command}
	if err != nil {
		e.Reason = screen.CodeOf(err)
	}
	c.log.Write(e)
}

// gate：系统支持、开关开着、有对应的系统许可，三样都过才往下走。
func (c *screenCmd) gate(needScreen, needInput bool) error {
	if !c.sys.supported() {
		return c.sys.unsupported()
	}
	if err := screen.RequireOn(c.config); err != nil {
		return err
	}
	// Keep input and its confirmation frame within a single claim. Never lock the switch
	// file itself: the owner must be able to revoke access while a batch is running.
	if c.releaseScreen == nil {
		release, err := claimAgentScreen(c.config + ".agent.lock")
		if err != nil {
			return err
		}
		c.releaseScreen = release
	}
	p := c.sys.check()
	if c.sys.windowsDesktop && (needScreen && !p.ScreenRecording || needInput && !p.Accessibility) {
		return screen.Errorf(screen.CodeDesktopUnavailable, "Unlock the Windows desktop and run PAC in the signed-in session.")
	}
	if needScreen && !p.ScreenRecording {
		return screen.DeniedScreenRecording()
	}
	if needInput && !p.Accessibility {
		return screen.DeniedAccessibility()
	}
	return nil
}

// announce：新的一轮使用开始时，在设备上弹一条通知。
func (c *screenCmd) announce() {
	if c.config == "" {
		return
	}
	conn, _, _ := strings.Cut(c.session, ".")
	if !screen.FirstUse(c.config+".use", c.peer+"/"+conn, c.now()) {
		return
	}
	who := c.peer
	if who == "" {
		who = "云电脑"
	}
	label := who + " 的 Agent"
	if who == "Local Agent" {
		label = "本地 Agent"
	}
	c.sys.notify("PAC", label+" 正在使用这台设备的屏幕与键鼠。可在 PAC「设置 · 这台设备」中关闭屏幕与键鼠权限。")
}

func (c *screenCmd) snapshot(display, maxWidth int, format, out string, asJSON bool, regionArg string) (map[string]any, error) {
	if format == "jpg" {
		format = "jpeg"
	}
	command := fmt.Sprintf("snapshot display %d", display)
	if format != "jpeg" && format != "png" {
		return nil, screen.Errorf(screen.CodeInvalid, "format must be jpeg or png")
	}
	var region *screen.Rect
	if regionArg != "" {
		r, err := parseRegion(regionArg)
		if err != nil {
			return nil, err
		}
		region = &r
		command += " region " + regionArg
	}
	if out == "" && !asJSON {
		return nil, screen.Errorf(screen.CodeInvalid, "say where the image goes: --json, --out FILE or --out -")
	}
	if err := c.gate(true, false); err != nil {
		c.record(command, err)
		return nil, err
	}
	observed := c.now().UnixMilli()
	shot, err := c.capture(display, maxWidth, format, region)
	if err == nil {
		err = screen.RequireOn(c.config)
	}
	if err != nil {
		c.record(command, err)
		return nil, err
	}
	c.announce()
	c.record(fmt.Sprintf("%s, %d x %d %s", command, shot.width, shot.height, format), nil)
	result := spaceResult(shot.space, maxWidth)
	result["format"], result["bytes"] = format, len(shot.data)
	if region == nil {
		result["inputView"] = shot.view
		result["inputAt"] = observed
		if out == "-" {
			// Only advertise binary follow-ups to a client using that transport.
			result["inputBinary"] = true
			if os.Getenv(sshd.EnvScreenChannel) == "1" {
				result["inputChannel"] = 1
			}
		}
	}
	if region != nil {
		// 图是这一块放大后的样子；回到截图坐标：x = region.x + 图上的 x / regionScale。
		result["width"], result["height"] = shot.width, shot.height
		result["snapshotWidth"], result["snapshotHeight"] = shot.space.ImageWidth, shot.space.ImageHeight
		result["region"], result["regionScale"] = *region, shot.regionScale
	}
	switch {
	case out == "-":
		if _, err := c.stdout.Write(shot.data); err != nil {
			return nil, err
		}
	case out != "":
		if err := os.WriteFile(out, shot.data, 0o600); err != nil {
			return nil, screen.Errorf(screen.CodeInvalid, "cannot write the image: %v", err)
		}
		result["path"] = out
	default:
		result["data"] = base64.StdEncoding.EncodeToString(shot.data)
	}
	return result, nil
}

type screenshot struct {
	space         screen.Space
	view          string
	data          []byte
	width, height int
	regionScale   float64
}

// The coordinate system can change between calls, even with the same display index.
func screenView(d screen.Display, maxWidth int) string {
	b, _ := json.Marshal(d)
	sum := sha256.Sum256(fmt.Appendf(b, "/%d", effectiveMaxWidth(maxWidth)))
	return fmt.Sprintf("%x", sum[:16])
}

// parseRegion 认 "x,y,w,h"（截图像素坐标）。
func parseRegion(s string) (screen.Rect, error) {
	parts := strings.Split(s, ",")
	var v [4]float64
	if len(parts) != 4 {
		return screen.Rect{}, screen.Errorf(screen.CodeInvalid, "region must be x,y,width,height")
	}
	for i, p := range parts {
		f, err := strconv.ParseFloat(strings.TrimSpace(p), 64)
		if err != nil || math.IsNaN(f) || math.IsInf(f, 0) || f < 0 {
			return screen.Rect{}, screen.Errorf(screen.CodeInvalid, "region must be x,y,width,height in snapshot pixels")
		}
		v[i] = f
	}
	if v[2] < 1 || v[3] < 1 {
		return screen.Rect{}, screen.Errorf(screen.CodeInvalid, "region must be at least 1 x 1 pixels")
	}
	return screen.Rect{X: v[0], Y: v[1], Width: v[2], Height: v[3]}, nil
}

func (c *screenCmd) capture(display, maxWidth int, format string, region *screen.Rect) (*screenshot, error) {
	displays, err := c.sys.displays()
	if err != nil {
		return nil, err
	}
	d, err := screen.PickDisplay(displays, display)
	if err != nil {
		return nil, err
	}
	space := screen.SpaceFor(d, maxWidth)
	if region != nil && (region.X+region.Width > float64(space.ImageWidth) || region.Y+region.Height > float64(space.ImageHeight)) {
		return nil, screen.Errorf(screen.CodeInvalid, "the region is outside the snapshot, which is %d x %d pixels", space.ImageWidth, space.ImageHeight)
	}
	shot := &screenshot{space: space, view: screenView(d, maxWidth), width: space.ImageWidth, height: space.ImageHeight, regionScale: 1}
	if region == nil && format == "jpeg" && c.sys.captureJPEG != nil {
		data, err := c.sys.captureJPEG(d, space)
		if err != nil {
			return nil, err
		}
		if len(data) > 0 {
			shot.data = data
			return shot, nil
		}
	}
	img, err := c.sys.capture(d)
	if err != nil {
		return nil, err
	}
	// A uniform crop is valid when the full screen has content. Check the source
	// directly, so magnifying small text never scales the entire Retina/4K screen.
	if screen.Blank(img) {
		if c.sys.windowsDesktop {
			return nil, screen.Errorf(screen.CodeBlank, "the screenshot is blank. Check that the Windows desktop is awake and unlocked")
		}
		return nil, screen.Errorf(screen.CodeBlank, "the screenshot is blank. Check whether the display is awake and unlocked and whether %s has Screen Recording permission in System Settings → Privacy & Security → Screen & System Audio Recording", version.CommandName)
	}
	var small *image.RGBA
	if region == nil {
		small = screen.Resize(img, space.ImageWidth, space.ImageHeight)
	} else {
		// 从原始截图里取这一块：截图坐标乘上原图和截图的比例。
		b := img.Bounds()
		sx, sy := float64(b.Dx())/float64(space.ImageWidth), float64(b.Dy())/float64(space.ImageHeight)
		rect := image.Rect(int(math.Floor(region.X*sx)), int(math.Floor(region.Y*sy)),
			int(math.Ceil((region.X+region.Width)*sx)), int(math.Ceil((region.Y+region.Height)*sy)))
		part := screen.Crop(img, rect)
		w, h := part.Bounds().Dx(), part.Bounds().Dy()
		limit := maxWidth
		if limit <= 0 {
			limit = screen.DefaultMaxWidth
		}
		if w > limit {
			h = max(1, int(math.Round(float64(h)*float64(limit)/float64(w))))
			w = limit
		}
		small = screen.Resize(part, w, h)
		shot.width, shot.height = w, h
		shot.regionScale = math.Round(float64(w)/region.Width*10000) / 10000
	}
	data, err := screen.Encode(small, format)
	if err != nil {
		return nil, err
	}
	shot.data = data
	return shot, nil
}

func spaceResult(s screen.Space, maxWidth int) map[string]any {
	if maxWidth <= 0 {
		maxWidth = screen.DefaultMaxWidth
	}
	return map[string]any{"display": s.Display, "width": s.ImageWidth, "height": s.ImageHeight, "scale": s.Scale, "maxWidth": maxWidth}
}

func (c *screenCmd) input(display, maxWidth int, dryRun, after bool, view string, since int64) (map[string]any, error) {
	data, err := io.ReadAll(io.LimitReader(c.stdin, (1<<20)+1))
	if err != nil {
		return nil, screen.Errorf(screen.CodeInvalid, "cannot read the actions: %v", err)
	}
	if len(data) > 1<<20 {
		return nil, screen.Errorf(screen.CodeInvalid, "actions exceed 1 MiB")
	}
	actions, err := screen.ParseActions(data)
	if err != nil {
		return nil, err
	}
	command := fmt.Sprintf("input display %d: %s", display, screen.Describe(actions))
	if !c.sys.supported() {
		return nil, c.sys.unsupported()
	}
	if !dryRun {
		if err := c.gate(view != "", true); err != nil {
			c.record(command, err)
			return nil, err
		}
	}
	events, space, target, err := c.plan(actions, display, maxWidth, view, after)
	if err != nil {
		if !dryRun {
			c.record(command, err)
		}
		return nil, err
	}
	result := spaceResult(space, maxWidth)
	result["actions"], result["summary"] = len(actions), screen.Describe(actions)
	if dryRun {
		result["dryRun"], result["events"] = true, screen.Redact(events)
		return result, nil
	}
	observed := c.now()
	if since > 0 {
		observed = time.UnixMilli(since)
	}
	if view != "" {
		// Never wait out a person and then act on the old screenshot.
		if c.userActiveSince(syntheticStamp{}, observed) {
			err = screen.Errorf(screen.CodeUserActive, "a person is using this device; no input was sent")
		}
	} else {
		err = c.yieldToUser()
		observed = c.now()
	}
	if err != nil {
		c.record(command, err)
		return nil, err
	}
	c.announce()
	c.watch = c.watchInput()
	if c.sys.checkDisplay != nil {
		if err := c.sys.checkDisplay(target, view != ""); err != nil {
			c.record(command, err)
			return nil, err
		}
	}
	if err := c.beforeFirstInput(observed); err != nil {
		c.record(command, err)
		return nil, err
	}
	c.record(command, nil)
	var sent syntheticStamp
	defer func() {
		if !sent.To.IsZero() {
			c.markSynthetic(sent.From, sent.To)
		}
	}()
	var held inputHolds
	// The picture is to show the effect of the last action, not of the pauses after it.
	last, first := len(actions)-1, -1
	for last >= 0 && actions[last].Type == "wait" {
		last--
	}
	if after && c.sys.thumbnail != nil {
		first = slices.IndexFunc(events, func(e screen.Event) bool { return e.Action == last })
	}
	var before screen.Thumbnail
	var pause time.Duration
	for i, e := range events {
		if i == first {
			before, _ = c.sys.thumbnail(target)
		}
		if len(before.Pixels) > 0 && e.Action > last {
			pause += time.Duration(e.Ms) * time.Millisecond
			continue
		}
		// The first event has just been checked. Even a short pause before the
		// next event can give a person time to take over or revoke access.
		if (i > 0 || i == first) && e.Kind != "wait" {
			err := screen.RequireOn(c.config)
			if err == nil && c.sys.checkDisplay != nil {
				err = c.sys.checkDisplay(target, view != "")
			}
			if err == nil && (view != "" || len(held) > 0 || e.Kind == "mouse_down") && (c.watch.person() || c.userActiveSince(sent, observed)) {
				err = screen.Errorf(screen.CodeUserActive, "a person is using this device")
			}
			if err != nil {
				c.record(fmt.Sprintf("input stopped after %d of %d events", i, len(events)), err)
				return nil, c.interruptInput(target, held, err, view != "" && !sent.To.IsZero(), e.Action)
			}
		}
		started := c.now()
		if err := c.sys.post(e); err != nil {
			c.record(fmt.Sprintf("input failed at event %d of %d", i+1, len(events)), err)
			if failure, ok := err.(*screen.Error); ok && failure.ButtonPosted {
				held.track(e, c.sys.windowsDesktop)
			}
			return nil, c.interruptInput(target, held, err, !sent.To.IsZero(), e.Action)
		}
		if e.Kind != "wait" {
			held.track(e, c.sys.windowsDesktop)
			c.watch.posted.Add(e)
			sent = syntheticStamp{From: started, To: c.now()}
		}
	}
	result["events"] = len(events)
	if len(before.Pixels) > 0 {
		c.settle(target, before, pause, result)
	}
	return result, nil
}

func (c *screenCmd) plan(actions []screen.Action, display, maxWidth int, view string, after bool) ([]screen.Event, screen.Space, screen.Display, error) {
	displays, err := c.sys.displays()
	if err != nil {
		return nil, screen.Space{}, screen.Display{}, err
	}
	d, err := screen.PickDisplay(displays, display)
	if err != nil {
		return nil, screen.Space{}, screen.Display{}, err
	}
	if view != "" && view != screenView(d, maxWidth) {
		return nil, screen.Space{}, d, screen.Errorf(screen.CodeSnapshotRequired, "the display changed; take a fresh full screenshot before input")
	}
	space := screen.SpaceFor(d, maxWidth)
	events, err := screen.Plan(actions, space)
	if after && len(events) > 0 && actions[len(actions)-1].Type != "wait" {
		// Leave time for a display refresh without paying twice for a release delay.
		if last := &events[len(events)-1]; last.Kind == "wait" {
			last.Ms = max(last.Ms, 32)
		} else {
			events = append(events, screen.Event{Kind: "wait", Ms: 32})
		}
	}
	return events, space, d, err
}

// Read the existing system permissions in a fresh process because macOS caches the result.
func screenHandler(binary, config, logPath string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", http.MethodGet)
			http.Error(w, "GET only", http.StatusMethodNotAllowed)
			return
		}
		cmd := exec.CommandContext(r.Context(), binary, "screen", "info", "--config", config, "--log", logPath)
		out, err := cmd.Output()
		w.Header().Set("Content-Type", "application/json")
		if len(out) == 0 {
			w.WriteHeader(http.StatusInternalServerError)
			json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": screen.CodeInternal, "message": fmt.Sprint(err)})
			return
		}
		w.Write(out)
	})
}
