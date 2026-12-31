package screen

import "bytes"

// Thumbnail is a small picture of a display without the pointer. It is never sent,
// only compared with others to see whether the screen has changed.
type Thumbnail struct {
	Width  int
	Pixels []byte // Four bytes for each pixel, no padding.
}

const (
	thumbnailWidth = 640
	thumbnailTile  = 8
)

// Changed is the share of the picture that differs from another frame, from 0
// to 1, counted in tiles so that a thin line weighs as much as a filled area.
func (t Thumbnail) Changed(from Thumbnail) float64 {
	row := t.Width * 4
	if row == 0 || row != from.Width*4 || len(t.Pixels) != len(from.Pixels) {
		return 1
	}
	columns := (t.Width + thumbnailTile - 1) / thumbnailTile
	height := len(t.Pixels) / row
	changed := 0
	for top := 0; top < height; top += thumbnailTile {
		seen := make([]bool, columns)
		for y := top; y < min(top+thumbnailTile, height); y++ {
			a, b := t.Pixels[y*row:(y+1)*row], from.Pixels[y*row:(y+1)*row]
			if bytes.Equal(a, b) {
				continue
			}
			for x := range columns {
				from, to := x*thumbnailTile*4, min((x+1)*thumbnailTile*4, row)
				if !seen[x] && differs(a[from:to], b[from:to]) {
					seen[x] = true
					changed++
				}
			}
		}
	}
	return float64(changed) / float64(columns*((height+thumbnailTile-1)/thumbnailTile))
}

// differs ignores the last shades, which can vary under translucent windows.
func differs(a, b []byte) bool {
	for i := range a {
		if d := int(a[i]) - int(b[i]); d > 8 || d < -8 {
			return true
		}
	}
	return false
}
