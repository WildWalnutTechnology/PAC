package caps

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"
	"unicode/utf8"
)

func init() {
	register(Handler{Name: "camera.capture", Supported: cameraSupported, Run: cameraCapture})
	register(Handler{Name: "clipboard.read", Supported: clipboardReadSupported, Run: clipboardRead})
	register(Handler{Name: "clipboard.write", Supported: clipboardWriteSupported, Run: clipboardWrite})
	register(Handler{Name: "notify", Supported: notifySupported, Run: notify})
}

// ---------------------------------------------------------------- 相机

func cameraSupported() bool {
	switch runtime.GOOS {
	case "darwin":
		return has("imagesnap") || has("ffmpeg")
	case "linux":
		return has("ffmpeg")
	}
	return false
}

type cameraArgs struct {
	Device string  `json:"device,omitempty"` // macOS：设备名或序号；Linux：/dev/videoN
	Width  int     `json:"width,omitempty"`
	Height int     `json:"height,omitempty"`
	Warmup float64 `json:"warmup_sec,omitempty"` // 曝光预热，默认 1 秒
}

var noCameraRe = regexp.MustCompile(`(?i)no (video )?(capture )?devices?|could not find (video )?device|no such file or directory|no camera|not found any video|cannot open video device`)

func cameraCapture(ctx context.Context, c *Call) (*Outcome, error) {
	var a cameraArgs
	if err := decodeArgs(c, &a); err != nil {
		return nil, err
	}
	if a.Warmup <= 0 {
		a.Warmup = 1
	}
	outDir := filepath.Join(c.StateDir, "outputs")
	if err := os.MkdirAll(outDir, 0o700); err != nil {
		return nil, err
	}
	out := filepath.Join(outDir, safeName(c.ID)+".jpg")
	os.Remove(out)

	parent := ctx
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	var tool string
	var stderr []byte
	var err error
	switch runtime.GOOS {
	case "darwin":
		if has("imagesnap") {
			tool = "imagesnap"
			if list, _, lerr := run(ctx, nil, "imagesnap", "-l"); lerr == nil && countDeviceLines(string(list)) == 0 {
				return nil, Errf("no_camera", "no camera found")
			}
			args := []string{"-q", "-w", fmt.Sprintf("%.1f", a.Warmup)}
			if a.Device != "" {
				args = append(args, "-d", a.Device)
			}
			_, stderr, err = run(ctx, nil, "imagesnap", append(args, out)...)
		} else {
			tool = "ffmpeg"
			dev := a.Device
			if dev == "" {
				dev = "0"
			}
			args := []string{"-hide_banner", "-loglevel", "error", "-f", "avfoundation", "-framerate", "30"}
			if a.Width > 0 && a.Height > 0 {
				args = append(args, "-video_size", fmt.Sprintf("%dx%d", a.Width, a.Height))
			}
			args = append(args, "-i", dev+":none", "-ss", fmt.Sprintf("%.1f", a.Warmup), "-frames:v", "1", "-y", out)
			_, stderr, err = run(ctx, nil, "ffmpeg", args...)
		}
	case "linux":
		tool = "ffmpeg"
		dev := a.Device
		if dev == "" {
			matches, _ := filepath.Glob("/dev/video*")
			if len(matches) == 0 {
				return nil, Errf("no_camera", "no /dev/video* device")
			}
			dev = matches[0]
		}
		args := []string{"-hide_banner", "-loglevel", "error", "-f", "v4l2"}
		if a.Width > 0 && a.Height > 0 {
			args = append(args, "-video_size", fmt.Sprintf("%dx%d", a.Width, a.Height))
		}
		args = append(args, "-i", dev, "-ss", fmt.Sprintf("%.1f", a.Warmup), "-frames:v", "1", "-y", out)
		_, stderr, err = run(ctx, nil, "ffmpeg", args...)
	default:
		return nil, Errf("unsupported", "camera is not supported on %s", runtime.GOOS)
	}
	if err != nil && parent.Err() != nil {
		return nil, parent.Err()
	}
	if err != nil && ctx.Err() != nil {
		// macOS 上没有相机权限时，采集进程会一直等，不报错。
		return nil, Errf("camera_timeout", "%s did not return a frame within 30s. On macOS, check camera access in System Settings > Privacy & Security > Camera", tool)
	}
	fi, serr := os.Stat(out)
	if err != nil || serr != nil || fi.Size() == 0 {
		msg := strings.TrimSpace(string(stderr))
		if noCameraRe.MatchString(msg) {
			return nil, Errf("no_camera", "%s", msg)
		}
		if msg == "" && err != nil {
			msg = err.Error()
		}
		return nil, Errf("capture_failed", "%s: %s", tool, msg)
	}
	return &Outcome{
		Result: map[string]any{"tool": tool, "mime": "image/jpeg", "captured_at": time.Now().UTC().Format(time.RFC3339)},
		Output: &Output{Path: out, Name: "camera-" + time.Now().Format("20060102-150405") + ".jpg", Temp: true, MIME: "image/jpeg"},
	}, nil
}

// countDeviceLines 数 `imagesnap -l` 输出里的设备行。
func countDeviceLines(s string) int {
	n := 0
	for _, l := range strings.Split(s, "\n") {
		l = strings.TrimSpace(l)
		if l == "" || strings.HasPrefix(l, "Video Devices") {
			continue
		}
		n++
	}
	return n
}

func safeName(s string) string {
	return strings.Map(func(r rune) rune {
		if r == '/' || r == '\\' || r == ':' || r == 0 {
			return '_'
		}
		return r
	}, s)
}

// ---------------------------------------------------------------- 剪贴板

func clipboardReadSupported() bool {
	switch runtime.GOOS {
	case "darwin":
		return has("pbpaste")
	case "linux":
		return has("wl-paste") || has("xclip") || has("xsel")
	case "windows":
		return has("powershell")
	}
	return false
}

func clipboardWriteSupported() bool {
	switch runtime.GOOS {
	case "darwin":
		return has("pbcopy")
	case "linux":
		return has("wl-copy") || has("xclip") || has("xsel")
	case "windows":
		return has("powershell")
	}
	return false
}

func clipboardRead(ctx context.Context, c *Call) (*Outcome, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	var out, stderr []byte
	var err error
	switch {
	case runtime.GOOS == "darwin":
		out, stderr, err = run(ctx, nil, "pbpaste")
	case runtime.GOOS == "windows":
		out, stderr, err = run(ctx, nil, "powershell", "-NoProfile", "-Command", "Get-Clipboard -Raw")
	case os.Getenv("WAYLAND_DISPLAY") != "" && has("wl-paste"):
		out, stderr, err = run(ctx, nil, "wl-paste", "--no-newline")
	case has("xclip"):
		out, stderr, err = run(ctx, nil, "xclip", "-selection", "clipboard", "-o")
	case has("xsel"):
		out, stderr, err = run(ctx, nil, "xsel", "--clipboard", "--output")
	default:
		return nil, Errf("unsupported", "no clipboard tool")
	}
	if err != nil {
		return nil, Errf("clipboard_failed", "%v: %s", err, strings.TrimSpace(string(stderr)))
	}
	truncated := false
	if len(out) > MaxOutput {
		out, truncated = out[:MaxOutput], true
	}
	if !utf8.Valid(out) {
		return nil, Errf("not_text", "clipboard content is not text")
	}
	return &Outcome{Result: map[string]any{"text": string(out), "truncated": truncated}}, nil
}

type clipboardWriteArgs struct {
	Text string `json:"text"`
}

func clipboardWrite(ctx context.Context, c *Call) (*Outcome, error) {
	var a clipboardWriteArgs
	if err := decodeArgs(c, &a); err != nil {
		return nil, err
	}
	if len(a.Text) > MaxOutput {
		return nil, Errf("too_large", "text is larger than %d bytes", MaxOutput)
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	in := []byte(a.Text)
	var stderr []byte
	var err error
	switch {
	case runtime.GOOS == "darwin":
		_, stderr, err = run(ctx, in, "pbcopy")
	case runtime.GOOS == "windows":
		_, stderr, err = run(ctx, in, "powershell", "-NoProfile", "-Command", "$input | Out-String | Set-Clipboard")
	case os.Getenv("WAYLAND_DISPLAY") != "" && has("wl-copy"):
		_, stderr, err = run(ctx, in, "wl-copy")
	case has("xclip"):
		_, stderr, err = run(ctx, in, "xclip", "-selection", "clipboard", "-i")
	case has("xsel"):
		_, stderr, err = run(ctx, in, "xsel", "--clipboard", "--input")
	default:
		return nil, Errf("unsupported", "no clipboard tool")
	}
	if err != nil {
		return nil, Errf("clipboard_failed", "%v: %s", err, strings.TrimSpace(string(stderr)))
	}
	return &Outcome{Result: map[string]any{"bytes": len(in)}}, nil
}

// ---------------------------------------------------------------- 通知

func notifySupported() bool {
	switch runtime.GOOS {
	case "darwin":
		return has("osascript")
	case "linux":
		return has("notify-send")
	}
	return false
}

type notifyArgs struct {
	Title   string `json:"title,omitempty"`
	Message string `json:"message"`
}

func notify(ctx context.Context, c *Call) (*Outcome, error) {
	var a notifyArgs
	if err := decodeArgs(c, &a); err != nil {
		return nil, err
	}
	if a.Title == "" {
		a.Title = "PAC"
	}
	if a.Message == "" {
		return nil, Errf("bad_args", "message is required")
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	var stderr []byte
	var err error
	switch runtime.GOOS {
	case "darwin":
		// 文本经 argv 传进去，不拼进脚本，避免注入。
		_, stderr, err = run(ctx, nil, "osascript",
			"-e", "on run argv", "-e", "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run",
			a.Title, a.Message)
	case "linux":
		_, stderr, err = run(ctx, nil, "notify-send", "--", a.Title, a.Message)
	default:
		return nil, Errf("unsupported", "notifications are not supported on %s", runtime.GOOS)
	}
	if err != nil {
		return nil, Errf("notify_failed", "%v: %s", err, strings.TrimSpace(string(stderr)))
	}
	return &Outcome{Result: map[string]any{"shown": true}}, nil
}
