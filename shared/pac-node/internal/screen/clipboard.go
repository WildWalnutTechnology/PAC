package screen

import "github.com/wuzihuang/pac/pac-node/internal/screen/wire"

// MaxClipboardBytes 是一次剪贴板同步、`screen clipboard set` 最多多少字节的文字（契约第 3、4 节）。
const MaxClipboardBytes = wire.MaxClipboardBytes

// ClipboardText 是剪贴板里的文字。Concealed：内容标了隐藏或瞬时（密码管理器写的），不能外发。
type ClipboardText struct {
	Text      string
	Concealed bool
	Count     int64
}

// Clipboard 是系统剪贴板（只管文字）。
type Clipboard interface {
	// ChangeCount 每次剪贴板内容变化都会变；只用来比较是否变了。
	ChangeCount() (int64, error)
	Read() (ClipboardText, error)
	// Write 写入文字，返回写入后的 ChangeCount，用来认出自己写的内容、不再回传。
	Write(text string) (int64, error)
}

// Window 是 `screen windows` 列出的一个窗口。Bounds 是所在显示器截图的像素坐标（和 snapshot、input 同一套）。
type Window struct {
	ID      uint32 `json:"id"`
	App     string `json:"app"`
	PID     int    `json:"pid"`
	Title   string `json:"title"`
	Bounds  Rect   `json:"bounds"`
	Display int    `json:"display"`
	// Points 是窗口在全局坐标里的位置（点），换算 Bounds 用；不输出。
	Points Rect `json:"-"`
}

// Rect 是一个矩形。
type Rect struct {
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
}
