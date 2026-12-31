package screen

import (
	"bytes"
	"encoding/binary"
	"hash/fnv"
	"image"
	"image/color"
	"image/png"
)

// win32CursorImage 把 GetIconInfo 的两张位图合成带透明通道的图。输入都已转成从上往下的 32 位 BGRA。
// 单色光标没有 bgra，mask 高 2h：上半是 AND 掩码，下半是 XOR 图。
//
// 反色像素（AND 为 1、XOR 非黑，例如经典的 I 形）没法在控制端还原：画成黑色加白边，
// 深浅背景上都看得见。
func win32CursorImage(mask, bgra []byte, w, h int) *image.NRGBA {
	size := w * h * 4
	if w <= 0 || h <= 0 || len(mask) < size || (bgra == nil && len(mask) < 2*size) || (bgra != nil && len(bgra) < size) {
		return nil
	}
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	alpha := false
	for i := 3; bgra != nil && i < size; i += 4 {
		alpha = alpha || bgra[i] != 0
	}
	xor := bgra
	if xor == nil {
		xor = mask[size:]
	}
	inverted := make([]bool, w*h)
	for i := 0; i < size; i += 4 {
		b, g, r := xor[i], xor[i+1], xor[i+2]
		switch lit := b|g|r != 0; {
		case alpha:
			copy(img.Pix[i:], []byte{r, g, b, bgra[i+3]})
		case mask[i] == 0:
			copy(img.Pix[i:], []byte{r, g, b, 255})
		case lit:
			img.Pix[i+3] = 255
			inverted[i/4] = true
		}
	}
	for i, inv := range inverted {
		if !inv {
			continue
		}
		x, y := i%w, i/w
		for _, p := range [...]image.Point{{X: x - 1, Y: y}, {X: x + 1, Y: y}, {X: x, Y: y - 1}, {X: x, Y: y + 1}} {
			if p.In(img.Rect) && img.NRGBAAt(p.X, p.Y).A == 0 {
				img.SetNRGBA(p.X, p.Y, color.NRGBA{R: 255, G: 255, B: 255, A: 255})
			}
		}
	}
	return img
}

// win32CursorShape 把物理像素换成控制端用的点。形状没变时不编 PNG。
func win32CursorShape(img *image.NRGBA, hotX, hotY, dpi int, last uint64) (CursorShape, error) {
	const (
		nominal = 32  // 100% 缩放下的标准光标边长
		largest = 128 // 浏览器不接受更大的自定义光标
	)
	w, h := img.Rect.Dx(), img.Rect.Dy()
	edge := float64(max(w, h))
	// 应用自带的单一尺寸光标在高分屏上仍是 32 像素，不能再除一次缩放比例。
	scale := min(max(1, float64(dpi)/96), max(1, edge/nominal))
	scale = max(scale, edge/largest)
	shape := CursorShape{
		Width: max(1, float64(w)/scale), Height: max(1, float64(h)/scale),
		HotX: float64(min(max(0, hotX), w-1)) / scale, HotY: float64(min(max(0, hotY), h-1)) / scale,
	}
	hash := fnv.New64a()
	_ = binary.Write(hash, binary.LittleEndian, []float64{shape.Width, shape.Height, shape.HotX, shape.HotY})
	_, _ = hash.Write(img.Pix)
	if shape.ID = hash.Sum64(); shape.ID == last {
		return shape, nil
	}
	var out bytes.Buffer
	if err := png.Encode(&out, img); err != nil {
		return CursorShape{}, err
	}
	shape.PNG = out.Bytes()
	return shape, nil
}

// win32HiddenCursor 是应用藏起光标时的形状：一个透明像素，控制端也就什么都不画。
func win32HiddenCursor(last uint64) (CursorShape, error) {
	return win32CursorShape(image.NewNRGBA(image.Rect(0, 0, 1, 1)), 0, 0, 96, last)
}
