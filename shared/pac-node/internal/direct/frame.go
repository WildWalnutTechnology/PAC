package direct

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"

	"github.com/wuzihuang/pac/pac-node/internal/screen"
)

// 帧格式（pac-node/docs/screen-protocol-v2.md 第 3 节）：type:u8 | length:u32 大端 | payload[length]。
// 握手只用到控制帧；之后的帧原样在连接和子进程之间转发，由子进程自己检查。
const (
	FrameControl   = 0x01
	FrameVideo     = 0x02
	FrameClipboard = 0x03

	// MaxControl 是控制帧的上限。
	MaxControl = 64 << 10
)

var (
	ErrFrameType     = errors.New("the first frame is not a control frame")
	ErrFrameTooLarge = errors.New("the control frame is larger than 64 KiB")
	ErrNotObject     = errors.New("the control frame is not a JSON object")
)

// ReadControl 读一个控制帧，回它的 JSON 对象原文。type 不是 0x01、长度超过上限、内容不是 JSON 对象时报错，
// 超长时不读内容。
func ReadControl(r io.Reader) ([]byte, error) {
	var head [5]byte
	if _, err := io.ReadFull(r, head[:]); err != nil {
		return nil, err
	}
	if head[0] != FrameControl {
		return nil, ErrFrameType
	}
	n := binary.BigEndian.Uint32(head[1:])
	if n > MaxControl {
		return nil, ErrFrameTooLarge
	}
	payload := make([]byte, n)
	if _, err := io.ReadFull(r, payload); err != nil {
		return nil, err
	}
	trimmed := bytes.TrimSpace(payload)
	if len(trimmed) == 0 || trimmed[0] != '{' || !json.Valid(trimmed) {
		return nil, ErrNotObject
	}
	return payload, nil
}

// WriteControl 把 v 编成 JSON 写成一个控制帧。
func WriteControl(w io.Writer, v any) error {
	payload, err := json.Marshal(v)
	if err != nil {
		return err
	}
	if len(payload) > MaxControl {
		return fmt.Errorf("control frame of %d bytes", len(payload))
	}
	buf := make([]byte, 5+len(payload))
	buf[0] = FrameControl
	binary.BigEndian.PutUint32(buf[1:5], uint32(len(payload)))
	copy(buf[5:], payload)
	_, err = w.Write(buf)
	return err
}

// Hello 是控制端连上 3780 后发的第一个控制帧。
type Hello struct {
	Type      string           `json:"type"`
	Ticket    string           `json:"ticket"`
	Protocol  int              `json:"protocol"`
	Display   int              `json:"display,omitempty"`
	Quality   string           `json:"quality,omitempty"`
	Codec     string           `json:"codec,omitempty"`
	Viewport  *screen.Viewport `json:"viewport,omitempty"`
	FrameAck  bool             `json:"frameAck,omitempty"`
	VolcRTC   bool             `json:"volcRtc,omitempty"`   // Capability only. Never accept a room or a helper path here.
	VolcRenew bool             `json:"volcRenew,omitempty"` // Can replace the subscriber token inside an existing room.
	VolcInput bool             `json:"volcInput,omitempty"` // Can consume a separate, input-only native handoff.
	// Window 只共享这一个窗口：`screen windows` 的 id、程序名或别名（screen.MatchWindow）。
	Window string `json:"window,omitempty"`
	// Takeover 为真时，已授权控制端可接管当前已存在的屏幕共享请求或会话。
	Takeover bool `json:"takeover,omitempty"`
}

var (
	qualities = map[string]bool{"auto": true, "smooth": true, "balanced": true, "high": true, "original": true}
	codecs    = map[string]bool{"jpeg": true, "h264": true}
)

// MaxDisplay 是 --display 最大能写几。
const MaxDisplay = 16

// ParseHello 解析并检查 direct_hello。
func ParseHello(payload []byte) (*Hello, error) {
	var h Hello
	if err := json.Unmarshal(payload, &h); err != nil {
		return nil, refuse("bad_hello", "the first message cannot be read")
	}
	switch {
	case h.Type != "direct_hello":
		return nil, refuse("bad_hello", "the first message must be direct_hello")
	case h.Protocol != 2:
		return nil, refuse("bad_hello", "only screen protocol 2 is offered here")
	case h.Display < 0 || h.Display > MaxDisplay:
		return nil, refuse("bad_hello", "no such display")
	case h.Quality != "" && !qualities[h.Quality]:
		return nil, refuse("bad_hello", "unknown quality")
	case h.Codec != "" && !codecs[h.Codec]:
		return nil, refuse("bad_hello", "unknown codec")
	case h.Viewport != nil && !h.Viewport.Valid():
		return nil, refuse("bad_hello", "invalid viewport")
	case h.Window != "" && !screen.ValidWindowQuery(h.Window):
		return nil, refuse("bad_hello", "invalid window")
	case h.Ticket == "":
		return nil, refuse("bad_ticket", "the ticket is missing")
	}
	return &h, nil
}

// shareArgs 是子进程的参数（pac-node 自己的路径之后的部分）。mode 取自票据，不取自 hello。
func shareArgs(mode string, h *Hello) []string {
	args := []string{"screen", "share", "--protocol", "2", "--mode", mode}
	if h.Display > 0 {
		args = append(args, "--display", fmt.Sprint(h.Display))
	}
	if h.Quality != "" {
		args = append(args, "--quality", h.Quality)
	}
	if h.Codec != "" {
		args = append(args, "--codec", h.Codec)
	}
	if h.Viewport != nil {
		args = append(args, "--viewport", h.Viewport.String())
	}
	if h.Window != "" {
		args = append(args, "--window", h.Window)
	}
	if h.Takeover {
		args = append(args, "--takeover")
	}
	return args
}
