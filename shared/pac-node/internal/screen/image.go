package screen

import (
	"bytes"
	"image"
	"image/draw"
	"image/jpeg"
	"image/png"
)

// Resize 把图缩到 w x h：每个目标像素取它盖住的那块源像素的平均（缩小时不出锯齿）。
func Resize(src image.Image, w, h int) *image.RGBA {
	b := src.Bounds()
	rgba, ok := src.(*image.RGBA)
	if !ok || b.Min != (image.Point{}) {
		rgba = image.NewRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
		draw.Draw(rgba, rgba.Bounds(), src, b.Min, draw.Src)
	}
	sw, sh := rgba.Bounds().Dx(), rgba.Bounds().Dy()
	if sw == w && sh == h {
		return rgba
	}
	dst := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		y0, y1 := y*sh/h, (y+1)*sh/h
		if y1 <= y0 {
			y1 = y0 + 1
		}
		for x := 0; x < w; x++ {
			x0, x1 := x*sw/w, (x+1)*sw/w
			if x1 <= x0 {
				x1 = x0 + 1
			}
			var r, g, bl, a, n uint32
			for sy := y0; sy < y1; sy++ {
				row := rgba.Pix[sy*rgba.Stride+x0*4 : sy*rgba.Stride+x1*4]
				for i := 0; i < len(row); i += 4 {
					r += uint32(row[i])
					g += uint32(row[i+1])
					bl += uint32(row[i+2])
					a += uint32(row[i+3])
					n++
				}
			}
			o := y*dst.Stride + x*4
			dst.Pix[o], dst.Pix[o+1], dst.Pix[o+2], dst.Pix[o+3] = uint8(r/n), uint8(g/n), uint8(bl/n), uint8(a/n)
		}
	}
	return dst
}

// Blank 说一张图是不是只有一种颜色：没有屏幕录制权限、显示器睡着时截到的就是这样。
func Blank(img image.Image) bool {
	bounds := img.Bounds()
	if bounds.Empty() {
		return true
	}
	var pix []byte
	var stride int
	switch src := img.(type) {
	case *image.RGBA:
		pix, stride = src.Pix, src.Stride
	case *image.NRGBA:
		pix, stride = src.Pix, src.Stride
	default:
		r, g, b, _ := img.At(bounds.Min.X, bounds.Min.Y).RGBA()
		for y := bounds.Min.Y; y < bounds.Max.Y; y++ {
			for x := bounds.Min.X; x < bounds.Max.X; x++ {
				rr, gg, bb, _ := img.At(x, y).RGBA()
				if rr != r || gg != g || bb != b {
					return false
				}
			}
		}
		return true
	}
	for y := 0; y < bounds.Dy(); y++ {
		row := pix[y*stride : y*stride+bounds.Dx()*4]
		for i := 0; i < len(row); i += 4 {
			if row[i] != pix[0] || row[i+1] != pix[1] || row[i+2] != pix[2] {
				return false
			}
		}
	}
	return true
}

// Encode 把图编成 jpeg（质量 80）或 png。
func Encode(img *image.RGBA, format string) ([]byte, error) {
	var buf bytes.Buffer
	switch format {
	case "png":
		if err := (&png.Encoder{CompressionLevel: png.BestSpeed}).Encode(&buf, img); err != nil {
			return nil, err
		}
	case "jpeg", "jpg":
		return EncodeJPEG(img, 80)
	default:
		return nil, Errorf(CodeInvalid, "format must be jpeg or png")
	}
	return buf.Bytes(), nil
}

// EncodeJPEG 按质量 q（1–100）编 JPEG。截屏没有透明，按不透明编码。
func EncodeJPEG(img *image.RGBA, q int) ([]byte, error) {
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: min(100, max(1, q))}); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// Crop 取图上的一块（r 是图的坐标），越界的部分裁掉。
func Crop(src image.Image, r image.Rectangle) *image.RGBA {
	b := src.Bounds()
	r = r.Add(b.Min).Intersect(b)
	dst := image.NewRGBA(image.Rect(0, 0, r.Dx(), r.Dy()))
	draw.Draw(dst, dst.Bounds(), src, r.Min, draw.Src)
	return dst
}
