package screen

import "github.com/wuzihuang/pac/pac-node/internal/screen/wire"

// MaxClipboardImage 是一次图片剪贴板同步最多多少字节的 PNG。
const MaxClipboardImage = wire.MaxClipboardImage

// ImageClipboard 是还能读写图片的剪贴板。平台不支持时，Clipboard 不实现它。
type ImageClipboard interface {
	// ReadImage 返回 PNG。没有图片时 PNG 为空；内容标了隐藏时 Concealed 为真。
	ReadImage() (ClipboardImage, error)
	// WriteImage 写入 PNG，返回写入后的 ChangeCount。
	WriteImage(png []byte) (int64, error)
}

// ClipboardImage 是剪贴板里的图片。
type ClipboardImage struct {
	PNG       []byte
	Concealed bool
	Count     int64
}

// FileClipboard 是还能放文件的剪贴板：放的是文件路径，不是内容。
type FileClipboard interface {
	// ReadFiles 在剪贴板里是文件时返回它们的路径，否则 Paths 为空。
	ReadFiles() (ClipboardFiles, error)
	WriteFiles(paths []string) (int64, error)
}

// ClipboardFiles 是剪贴板里的文件和文件夹。
type ClipboardFiles struct {
	Paths     []string
	Concealed bool
	Count     int64
}

// HostMute 让这台设备在会话期间静音，声音仍可传给控制端。
type HostMute interface {
	// Hold 静音当前的默认输出；会话中反复调用，默认输出换了设备时跟过去。
	// 同一台设备只静音一次：本机用户自己打开声音后不再抢回来。
	Hold() error
	// Restore 恢复每台设备原来的状态。
	Restore()
}

// 虚拟屏的数量上限：一次会话最多 3 块，连同物理屏最多 5 块。
const (
	MaxVirtualDisplays = 3
	MaxTotalDisplays   = 5
)

// VirtualDisplays 在会话期间给这台设备加虚拟屏。
type VirtualDisplays interface {
	// Add 建一块 width×height 像素的虚拟屏，返回它的 Display.ID。
	Add(width, height int, scale float64) (uint32, error)
	Remove(id uint32) error
	// Close 删除全部虚拟屏。
	Close()
}
