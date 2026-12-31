package screen

import (
	"bytes"
	"encoding/binary"
	"errors"
	"image"
	"image/color"
	"image/png"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

// 剪贴板 DIB 不带 BITMAPFILEHEADER。先检查行宽和像素总数再分配，兼容画图、截图工具
// 的 BI_RGB，以及 Office 的带通道掩码的 BITMAPV5HEADER。
const (
	winClipboardPixels = 32 << 20
	winDIBLimit        = winClipboardPixels*4 + 124
	winFileListLimit   = 256 << 10
)

var errClipboardFormat = errors.New("invalid Windows clipboard data")

func dibPNG(data []byte) ([]byte, error) {
	if len(data) < 40 || len(data) > winDIBLimit {
		return nil, errClipboardFormat
	}
	le := binary.LittleEndian
	header := int(le.Uint32(data))
	switch header {
	case 40, 52, 56, 108, 124:
	default:
		return nil, errClipboardFormat
	}
	if header > len(data) || le.Uint16(data[12:]) != 1 {
		return nil, errClipboardFormat
	}
	width, height := int(int32(le.Uint32(data[4:]))), int(int32(le.Uint32(data[8:])))
	top := height < 0
	if top {
		height = -height
	}
	if width <= 0 || height <= 0 || width > winClipboardPixels/height {
		return nil, errClipboardFormat
	}
	depth, kind := le.Uint16(data[14:]), le.Uint32(data[16:])
	if (depth != 24 && depth != 32) || (kind != 0 && kind != 3) || le.Uint32(data[32:]) != 0 {
		return nil, errClipboardFormat
	}
	offset := header
	alpha := false
	if kind == 3 {
		if depth != 32 || len(data) < 52 || le.Uint32(data[40:]) != 0xff0000 || le.Uint32(data[44:]) != 0xff00 || le.Uint32(data[48:]) != 0xff {
			return nil, errClipboardFormat
		}
		if header == 40 {
			offset = 52
		}
		alpha = header >= 56 && le.Uint32(data[52:]) == 0xff000000
	}
	step := int(depth / 8)
	stride := (width*step + 3) &^ 3
	if height > (len(data)-offset)/stride {
		return nil, errClipboardFormat
	}
	img := image.NewNRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		row := y
		if !top {
			row = height - 1 - y
		}
		src := data[offset+row*stride:]
		dst := img.Pix[y*img.Stride:]
		for x := 0; x < width; x++ {
			i, j := x*step, x*4
			dst[j], dst[j+1], dst[j+2], dst[j+3] = src[i+2], src[i+1], src[i], 255
			if alpha {
				dst[j+3] = src[i+3]
			}
		}
	}
	var out boundedPNG
	err := (&png.Encoder{CompressionLevel: png.BestSpeed}).Encode(&out, img)
	if out.Len() > MaxClipboardImage {
		return out.Bytes(), nil
	}
	return out.Bytes(), err
}

type boundedPNG struct{ bytes.Buffer }

func (w *boundedPNG) Write(p []byte) (int, error) {
	if w.Len()+len(p) > MaxClipboardImage {
		// 多留一个字节，让会话按 image_too_large 报告给控制端。
		w.Buffer.Write(p[:MaxClipboardImage+1-w.Len()])
		return 0, errClipboardFormat
	}
	return w.Buffer.Write(p)
}

// PNG 保留透明度，普通 DIB 为不识别 PNG 格式的应用提供白底的兼容副本。
func pngDIB(data []byte) ([]byte, error) {
	if len(data) == 0 || len(data) > MaxClipboardImage {
		return nil, errClipboardFormat
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > winClipboardPixels/cfg.Height {
		return nil, errClipboardFormat
	}
	img, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, errClipboardFormat
	}
	stride := (cfg.Width*3 + 3) &^ 3
	buf := make([]byte, 40+stride*cfg.Height)
	le := binary.LittleEndian
	le.PutUint32(buf, 40)
	le.PutUint32(buf[4:], uint32(cfg.Width))
	le.PutUint32(buf[8:], uint32(cfg.Height))
	le.PutUint16(buf[12:], 1)
	le.PutUint16(buf[14:], 24)
	le.PutUint32(buf[20:], uint32(len(buf)-40))
	for y := 0; y < cfg.Height; y++ {
		row := buf[40+(cfg.Height-1-y)*stride:]
		for x := 0; x < cfg.Width; x++ {
			c := color.RGBAModel.Convert(img.At(x, y)).(color.RGBA)
			white := 255 - c.A
			row[3*x], row[3*x+1], row[3*x+2] = c.B+white, c.G+white, c.R+white
		}
	}
	return buf, nil
}

// DROPFILES 后面是双 NUL 结尾的 UTF-16 文件名列表。只接受本地驱动器路径，
// 不能因为读到一个剪贴板条目就去连接网络共享或访问设备命名空间。
func winLocalFile(path string) bool {
	return len(path) > 3 && ((path[0] >= 'a' && path[0] <= 'z') || (path[0] >= 'A' && path[0] <= 'Z')) && path[1] == ':' && (path[2] == '\\' || path[2] == '/') && !strings.ContainsAny(path[2:], "\x00:") && utf8.ValidString(path)
}

func dropFiles(paths []string) ([]byte, error) {
	if len(paths) == 0 || len(paths) > 100 {
		return nil, errClipboardFormat
	}
	data := make([]byte, 20)
	le := binary.LittleEndian
	le.PutUint32(data, 20)
	le.PutUint32(data[16:], 1)
	for _, p := range paths {
		if len(p) > 32767*4 || !winLocalFile(p) {
			return nil, errClipboardFormat
		}
		for _, u := range utf16.Encode([]rune(p)) {
			data = le.AppendUint16(data, u)
		}
		data = le.AppendUint16(data, 0)
		if len(data) > winFileListLimit-2 {
			return nil, errClipboardFormat
		}
	}
	return le.AppendUint16(data, 0), nil
}
