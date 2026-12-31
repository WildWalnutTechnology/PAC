package caps

import (
	"context"
	"fmt"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

func init() {
	register(Handler{Name: "mic.record", Supported: micSupported, Run: micRecord})
	register(Handler{Name: "screen.snapshot", Supported: screenSupported, Run: screenSnapshot})
	register(Handler{Name: "forward.open", Run: forwardOpen})
	register(Handler{Name: "open_url", Supported: openURLSupported, Run: openURL})
}

// ---------------------------------------------------------------- 麦克风

func micSupported() bool {
	if !has("ffmpeg") {
		return false
	}
	switch runtime.GOOS {
	case "darwin":
		return true
	case "linux":
		if has("pactl") {
			return true
		}
		_, err := os.Stat("/dev/snd")
		return err == nil
	}
	return false
}

type micArgs struct {
	Seconds float64 `json:"seconds,omitempty"` // 默认 5，最多 120
	Device  string  `json:"device,omitempty"`  // macOS：音频设备序号；Linux：pulse/alsa 设备名
}

var noMicRe = regexp.MustCompile(`(?i)no (audio )?(capture )?devices?|could not find audio|input/output error|no such (file|device)|cannot open audio device|connection refused`)

// micRecord 录一段音频（16 kHz 单声道 WAV）。macOS 要先有麦克风权限，权限由拉起 pac-node 的 App 申请；
// 没有权限时采集进程会一直等，录音时长加 20 秒后返回 mic_timeout。
func micRecord(ctx context.Context, c *Call) (*Outcome, error) {
	var a micArgs
	if err := decodeArgs(c, &a); err != nil {
		return nil, err
	}
	if a.Seconds <= 0 {
		a.Seconds = 5
	}
	if a.Seconds > 120 {
		return nil, Errf("bad_args", "seconds must be at most 120")
	}
	out, err := outputPath(c, ".wav")
	if err != nil {
		return nil, err
	}
	var input []string
	switch runtime.GOOS {
	case "darwin":
		dev := a.Device
		if dev == "" {
			dev = macMicrophone(ctx)
		}
		input = []string{"-f", "avfoundation", "-i", ":" + dev}
	case "linux":
		dev := a.Device
		if dev == "" {
			dev = "default"
		}
		if has("pactl") {
			input = []string{"-f", "pulse", "-i", dev}
		} else {
			input = []string{"-f", "alsa", "-i", dev}
		}
	default:
		return nil, Errf("unsupported", "microphone is not supported on %s", runtime.GOOS)
	}
	args := append([]string{"-hide_banner", "-loglevel", "error"}, input...)
	args = append(args, "-t", fmt.Sprintf("%.2f", a.Seconds), "-ac", "1", "-ar", "16000", "-y", out)
	parent := ctx
	ctx, cancel := context.WithTimeout(ctx, time.Duration(a.Seconds*float64(time.Second))+20*time.Second)
	defer cancel()
	_, stderr, err := run(ctx, nil, "ffmpeg", args...)
	if err != nil && parent.Err() != nil {
		return nil, parent.Err()
	}
	if err != nil && ctx.Err() != nil {
		return nil, Errf("mic_timeout", "ffmpeg did not finish recording. On macOS, check microphone access in System Settings > Privacy & Security > Microphone")
	}
	fi, serr := os.Stat(out)
	if err != nil || serr != nil || fi.Size() <= 44 {
		msg := strings.TrimSpace(string(stderr))
		if noMicRe.MatchString(msg) {
			return nil, Errf("no_microphone", "%s", msg)
		}
		if msg == "" && err != nil {
			msg = err.Error()
		}
		return nil, Errf("capture_failed", "ffmpeg: %s", msg)
	}
	return &Outcome{
		Result: map[string]any{"tool": "ffmpeg", "mime": "audio/wav", "seconds": a.Seconds, "recorded_at": time.Now().UTC().Format(time.RFC3339)},
		Output: &Output{Path: out, Name: "mic-" + time.Now().Format("20060102-150405") + ".wav", Temp: true, MIME: "audio/wav"},
	}, nil
}

var avfDeviceRe = regexp.MustCompile(`\[(\d+)\] (.+)$`)

// ParseAVFAudioDevices 从 `ffmpeg -f avfoundation -list_devices true -i ""` 的输出里取音频设备（序号 → 名字）。
func ParseAVFAudioDevices(out string) [][2]string {
	var list [][2]string
	audio := false
	for _, l := range strings.Split(out, "\n") {
		if strings.Contains(l, "AVFoundation audio devices") {
			audio = true
			continue
		}
		if strings.Contains(l, "AVFoundation video devices") {
			audio = false
			continue
		}
		if m := avfDeviceRe.FindStringSubmatch(strings.TrimSpace(l)); audio && m != nil {
			list = append(list, [2]string{m[1], strings.TrimSpace(m[2])})
		}
	}
	return list
}

// macMicrophone 选默认麦克风：名字里有 Microphone / 麦克风 的设备优先（跳过 BlackHole 这类虚拟声卡），否则 0。
func macMicrophone(ctx context.Context) string {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	_, stderr, _ := run(ctx, nil, "ffmpeg", "-hide_banner", "-f", "avfoundation", "-list_devices", "true", "-i", "")
	devs := ParseAVFAudioDevices(string(stderr))
	for _, d := range devs {
		n := strings.ToLower(d[1])
		if strings.Contains(n, "microphone") || strings.Contains(d[1], "麦克风") {
			return d[0]
		}
	}
	for _, d := range devs {
		n := strings.ToLower(d[1])
		if !strings.Contains(n, "blackhole") && !strings.Contains(n, "soundflower") && !strings.Contains(n, "loopback") {
			return d[0]
		}
	}
	return "0"
}

// outputPath 是一次调用的产物在状态目录 outputs/ 下的路径（24 小时后删除）。
func outputPath(c *Call, ext string) (string, error) {
	dir := filepath.Join(c.StateDir, "outputs")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	p := filepath.Join(dir, safeName(c.ID)+ext)
	os.Remove(p)
	return p, nil
}

// ---------------------------------------------------------------- 屏幕

func screenTool() string {
	switch runtime.GOOS {
	case "darwin":
		if has("screencapture") {
			return "screencapture"
		}
	case "linux":
		switch {
		case os.Getenv("WAYLAND_DISPLAY") != "" && has("grim"):
			return "grim"
		case os.Getenv("DISPLAY") != "" && has("import"):
			return "import"
		case os.Getenv("DISPLAY") != "" && has("ffmpeg"):
			return "ffmpeg"
		case (os.Getenv("DISPLAY") != "" || os.Getenv("WAYLAND_DISPLAY") != "") && has("gnome-screenshot"):
			return "gnome-screenshot"
		}
	case "windows":
		if has("powershell") {
			return "powershell"
		}
	}
	return ""
}

func screenSupported() bool { return screenTool() != "" }

type screenArgs struct {
	Display int `json:"display,omitempty"` // 第几块屏幕，从 1 开始；默认主屏
}

const windowsScreenshot = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing;` +
	`$s=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds;` +
	`$b=New-Object System.Drawing.Bitmap $s.Width,$s.Height;` +
	`$g=[System.Drawing.Graphics]::FromImage($b);$g.CopyFromScreen($s.Location,[System.Drawing.Point]::Empty,$s.Size);` +
	`$b.Save($args[0],[System.Drawing.Imaging.ImageFormat]::Png)`

// screenSnapshot 截一张屏（PNG）。macOS 上要有屏幕录制权限，否则 screencapture 只能截到桌面背景。
func screenSnapshot(ctx context.Context, c *Call) (*Outcome, error) {
	var a screenArgs
	if err := decodeArgs(c, &a); err != nil {
		return nil, err
	}
	tool := screenTool()
	if tool == "" {
		return nil, Errf("unsupported", "no screenshot tool or no display")
	}
	out, err := outputPath(c, ".png")
	if err != nil {
		return nil, err
	}
	parent := ctx
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	var stderr []byte
	switch tool {
	case "screencapture":
		args := []string{"-x", "-t", "png"}
		if a.Display > 0 {
			args = append(args, "-D", strconv.Itoa(a.Display))
		}
		_, stderr, err = run(ctx, nil, "screencapture", append(args, out)...)
	case "grim":
		_, stderr, err = run(ctx, nil, "grim", out)
	case "import":
		_, stderr, err = run(ctx, nil, "import", "-window", "root", out)
	case "ffmpeg":
		_, stderr, err = run(ctx, nil, "ffmpeg", "-hide_banner", "-loglevel", "error", "-f", "x11grab", "-i", os.Getenv("DISPLAY"), "-frames:v", "1", "-y", out)
	case "gnome-screenshot":
		_, stderr, err = run(ctx, nil, "gnome-screenshot", "-f", out)
	case "powershell":
		_, stderr, err = run(ctx, nil, "powershell", "-NoProfile", "-Command", "& {"+windowsScreenshot+"}", out)
	}
	if err != nil && parent.Err() != nil {
		return nil, parent.Err()
	}
	fi, serr := os.Stat(out)
	if err != nil || serr != nil || fi.Size() == 0 {
		msg := strings.TrimSpace(string(stderr))
		if msg == "" && err != nil {
			msg = err.Error()
		}
		if msg == "" {
			msg = "no image written"
		}
		if runtime.GOOS == "darwin" {
			msg += ". Check screen recording access in System Settings > Privacy & Security > Screen Recording"
		}
		return nil, Errf("capture_failed", "%s: %s", tool, msg)
	}
	return &Outcome{
		Result: map[string]any{"tool": tool, "mime": "image/png", "captured_at": time.Now().UTC().Format(time.RFC3339)},
		Output: &Output{Path: out, Name: "screen-" + time.Now().Format("20060102-150405") + ".png", Temp: true, MIME: "image/png"},
	}, nil
}

// ---------------------------------------------------------------- 本机服务转发

type forwardArgs struct {
	Port int `json:"port"`
}

// forwardOpen 检查本机端口能不能借出（授权里列了这个端口，且本机 127.0.0.1 上有服务在听）。
// 之后云电脑每来一条 TCP 连接就发一个 OpenStream{kind:"forward", call_id: 这次调用}，
// 设备接到本机端口上（由通道完成，见 channel.forwards）。
func forwardOpen(ctx context.Context, c *Call) (*Outcome, error) {
	var a forwardArgs
	if err := decodeArgs(c, &a); err != nil {
		return nil, err
	}
	if a.Port <= 0 || a.Port > 65535 {
		return nil, Errf("bad_args", "port must be 1-65535")
	}
	if !c.Grants.AllowPort(a.Port) {
		return nil, &Error{Code: "denied", Message: fmt.Sprintf("port %d is not granted for forwarding on this device", a.Port), Denied: true}
	}
	conn, err := DialForward(ctx, a.Port)
	if err != nil {
		return nil, Errf("port_closed", "nothing is listening on 127.0.0.1:%d: %v", a.Port, err)
	}
	conn.Close()
	return &Outcome{Result: map[string]any{"port": a.Port, "host": "127.0.0.1"}}, nil
}

// DialForward 连本机回环地址上的端口。
func DialForward(ctx context.Context, port int) (net.Conn, error) {
	d := net.Dialer{Timeout: 3 * time.Second}
	return d.DialContext(ctx, "tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
}

// ---------------------------------------------------------------- 打开链接

func openURLSupported() bool {
	switch runtime.GOOS {
	case "darwin":
		return has("open")
	case "linux":
		return has("xdg-open") && (os.Getenv("DISPLAY") != "" || os.Getenv("WAYLAND_DISPLAY") != "")
	case "windows":
		return true
	}
	return false
}

type openURLArgs struct {
	URL string `json:"url"`
}

// openURL 在本机默认浏览器打开一个 http(s) 网址。隐私网关开启时由通道直接拒绝（2.13）。
func openURL(ctx context.Context, c *Call) (*Outcome, error) {
	var a openURLArgs
	if err := decodeArgs(c, &a); err != nil {
		return nil, err
	}
	u, err := url.Parse(a.URL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, Errf("bad_args", "url must be an absolute http(s) URL")
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	var stderr []byte
	switch runtime.GOOS {
	case "darwin":
		_, stderr, err = run(ctx, nil, "open", u.String())
	case "linux":
		_, stderr, err = run(ctx, nil, "xdg-open", u.String())
	case "windows":
		_, stderr, err = run(ctx, nil, "rundll32", "url.dll,FileProtocolHandler", u.String())
	}
	if err != nil {
		return nil, Errf("open_failed", "%v: %s", err, strings.TrimSpace(string(stderr)))
	}
	return &Outcome{Result: map[string]any{"opened": u.String()}}, nil
}
