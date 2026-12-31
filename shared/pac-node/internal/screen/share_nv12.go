package screen

import "image"

// rgbaToNV12 writes a top-down, tightly packed, limited range BT.601 frame.
// mfEncoder.open requires even dimensions. Sample the 2x2 chroma average
// once per block so that thin text does not take on the top-left pixel hue.
func rgbaToNV12(src *image.RGBA, dst []byte) {
	w, h := src.Rect.Dx(), src.Rect.Dy()
	uv := dst[w*h:]
	for y := 0; y < h; y += 2 {
		row := src.Pix[y*src.Stride:][:w*4]
		next := src.Pix[(y+1)*src.Stride:][:w*4]
		a, b := dst[y*w:][:w], dst[(y+1)*w:][:w]
		c := uv[y/2*w:][:w]
		for x := 0; x < w; x += 2 {
			i := x * 4
			r0, g0, b0 := int(row[i]), int(row[i+1]), int(row[i+2])
			r1, g1, b1 := int(row[i+4]), int(row[i+5]), int(row[i+6])
			r2, g2, b2 := int(next[i]), int(next[i+1]), int(next[i+2])
			r3, g3, b3 := int(next[i+4]), int(next[i+5]), int(next[i+6])
			a[x] = byte((66*r0+129*g0+25*b0+128)>>8 + 16)
			a[x+1] = byte((66*r1+129*g1+25*b1+128)>>8 + 16)
			b[x] = byte((66*r2+129*g2+25*b2+128)>>8 + 16)
			b[x+1] = byte((66*r3+129*g3+25*b3+128)>>8 + 16)
			r, g, blue := r0+r1+r2+r3, g0+g1+g2+g3, b0+b1+b2+b3
			c[x] = byte((-38*r-74*g+112*blue+512)>>10 + 128)
			c[x+1] = byte((112*r-94*g-18*blue+512)>>10 + 128)
		}
	}
}
