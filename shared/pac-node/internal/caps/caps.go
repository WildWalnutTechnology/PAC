// Package caps 是能力插件（ARCHITECTURE 2.7）。每项能力一个 Handler；
// 授权检查（能力开没开、Bot 允不允许）由通道在调用前做，Handler 里再做和参数有关的检查
// （路径在不在授权目录里、命令是不是禁用的）。
package caps

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"

	"github.com/wuzihuang/pac/pac-node/internal/grants"
)

// Streams 让 Handler 使用数据流。设备到云电脑的产物不用它，见 Outcome.Output。
type Streams interface {
	// Download 打开一条云电脑到设备的数据流，把内容写进 w，返回字节数和 SHA-256（hex）。
	Download(ctx context.Context, streamID string, w io.Writer) (int64, string, error)
	// Duplex 打开一条双向数据流（终端流），第一块带 hello 作为 meta。
	Duplex(ctx context.Context, streamID, hello string) (Duplex, error)
}

// Frame 是双向流上收到的一块。
type Frame struct {
	Data []byte
	Meta string // JSON，例如 {"resize":[120,40]}、{"signal":"INT"}
	EOF  bool   // 对方不再发送（例如标准输入结束）
}

// Duplex 是一条双向数据流。Send 并发安全。
type Duplex interface {
	Send(data []byte, meta string, eof bool) error
	// Recv 收下一块；对方结束整条流时返回 io.EOF。
	Recv() (*Frame, error)
	// Close 关闭发送方向，等对方结束这次调用（最多几秒）。
	Close() error
}

// Call 是一次调用。
type Call struct {
	ID       string
	Cap      string
	Args     json.RawMessage
	Source   grants.Source
	Grants   *grants.Grants
	StateDir string
	Streams  Streams
	// StreamID 返回这次调用要用的流 ID：等云电脑在 OpenStream 里给出（紧跟在 Invoke 后面），
	// 等不到时是 call_id + "." + suffix。
	StreamID func(ctx context.Context, suffix string) string
}

// Output 是要经文件流上传给云电脑的产物。上传由通道完成，结果里会加上 stream_id、size、sha256。
type Output struct {
	Path   string `json:"path"`
	Name   string `json:"name,omitempty"` // 云电脑存文件时用的文件名
	Offset int64  `json:"offset,omitempty"`
	Temp   bool   `json:"temp,omitempty"` // pac-node 自己的临时文件（拍的照片），24 小时后删除
	MIME   string `json:"mime,omitempty"`
}

// Outcome 是 Handler 的结果。
type Outcome struct {
	Result any     // 编码成 result_json
	Output *Output // 可选：要上传的文件
}

// Error 是带错误码的失败。Denied 为真时状态是 denied。
type Error struct {
	Code    string
	Message string
	Denied  bool
}

func (e *Error) Error() string { return e.Code + ": " + e.Message }

// Errf 返回一个带错误码的错误。
func Errf(code, format string, a ...any) *Error {
	return &Error{Code: code, Message: fmt.Sprintf(format, a...)}
}

// AsError 把任意错误转成 *Error：授权拒绝 → denied；其他 → 给定的默认错误码。
func AsError(err error, defCode string) *Error {
	var e *Error
	if errors.As(err, &e) {
		return e
	}
	var d *grants.DeniedError
	if errors.As(err, &d) {
		return &Error{Code: "denied", Message: d.Reason, Denied: true}
	}
	return &Error{Code: defCode, Message: err.Error()}
}

// Handler 是一项能力。
type Handler struct {
	Name string
	// Supported 判断这台设备上能不能做（平台、工具是否安装）。不支持的能力不出现在 Hello 里。
	Supported func() bool
	Run       func(ctx context.Context, c *Call) (*Outcome, error)
}

var registry = map[string]Handler{}

func init() {
	// 由 App 或 launchd 拉起时 PATH 往往只有系统目录；把常见的工具目录补上，
	// 这样 imagesnap、ffmpeg、nvidia-smi 这类另装的工具也找得到。
	extra := []string{"/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"}
	if runtime.GOOS == "windows" {
		return
	}
	path := os.Getenv("PATH")
	parts := filepath.SplitList(path)
	for _, d := range extra {
		if !slices.Contains(parts, d) {
			parts = append(parts, d)
		}
	}
	os.Setenv("PATH", strings.Join(parts, string(os.PathListSeparator)))
}

func register(h Handler) {
	if h.Supported == nil {
		h.Supported = func() bool { return true }
	}
	registry[h.Name] = h
}

// Get 按名字取能力。
func Get(name string) (Handler, bool) {
	h, ok := registry[name]
	return h, ok
}

// Names 返回所有已实现的能力名。
func Names() []string {
	var out []string
	for k := range registry {
		out = append(out, k)
	}
	slices.Sort(out)
	return out
}

// Offered 返回这台设备支持、并且本机授权已打开的能力。
func Offered(g *grants.Grants) []string { return OfferedOn(g, false) }

// OfferedOn 同 Offered，gateway 为真时再去掉隐私网关下禁用的能力（2.13）。
func OfferedOn(g *grants.Grants, gateway bool) []string {
	var out []string
	for _, n := range Names() {
		if registry[n].Supported() && g.Allowed(n) && g.CheckRoute(n, gateway) == nil {
			out = append(out, n)
		}
	}
	return out
}

// Unsupported 返回这台设备上做不了的能力（平台不支持、工具没装、没有显示器）。
func Unsupported() []string {
	var out []string
	for _, n := range Names() {
		if !registry[n].Supported() {
			out = append(out, n)
		}
	}
	return out
}

func decodeArgs(c *Call, v any) error {
	if len(c.Args) == 0 || string(c.Args) == "null" {
		return nil
	}
	if err := json.Unmarshal(c.Args, v); err != nil {
		return Errf("bad_args", "%v", err)
	}
	return nil
}

func has(name string) bool {
	_, err := exec.LookPath(name)
	return err == nil
}

// run 执行一条辅助命令（不是 exec 能力），返回 stdout。
func run(ctx context.Context, stdin []byte, name string, args ...string) ([]byte, []byte, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	var out, errb bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errb
	if stdin != nil {
		cmd.Stdin = bytes.NewReader(stdin)
	}
	err := cmd.Run()
	return out.Bytes(), errb.Bytes(), err
}

// capWriter 最多保留 max 字节，超出部分丢弃并记下。
type capWriter struct {
	max       int
	buf       bytes.Buffer
	truncated bool
}

func (w *capWriter) Write(p []byte) (int, error) {
	if room := w.max - w.buf.Len(); room < len(p) {
		if room > 0 {
			w.buf.Write(p[:room])
		}
		w.truncated = true
		return len(p), nil
	}
	return w.buf.Write(p)
}
