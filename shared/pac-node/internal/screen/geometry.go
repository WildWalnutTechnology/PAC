package screen

import "math"

// DefaultMaxWidth 是截图默认的最大宽度；`screen input` 不给 --max-width 时按同一个数换算。
const DefaultMaxWidth = 1280

// Display 是一块显示器。X、Y、Width、Height 是它在全局坐标里的位置和大小，单位是点
// （主显示器左上角是原点）；PixelWidth、PixelHeight 是实际像素。
type Display struct {
	Index       int     `json:"index"`
	ID          uint32  `json:"id"`
	Main        bool    `json:"main"`
	X           float64 `json:"x"`
	Y           float64 `json:"y"`
	Width       float64 `json:"width"`
	Height      float64 `json:"height"`
	PixelWidth  int     `json:"pixelWidth"`
	PixelHeight int     `json:"pixelHeight"`
	// Scale 是每个点有几个像素（Retina 屏是 2）。
	Scale float64 `json:"scale"`
}

// PickDisplay 按序号（从 1 起，1 是主显示器）取显示器；0 也是主显示器。
func PickDisplay(displays []Display, index int) (Display, error) {
	if index == 0 {
		index = 1
	}
	for _, d := range displays {
		if d.Index == index {
			return d, nil
		}
	}
	return Display{}, Errorf(CodeNoDisplay, "no display %d; this device has %d", index, len(displays))
}

// Space 是一张截图的坐标系：图的大小，和它盖住的那块屏幕（点）。
type Space struct {
	Display     int     `json:"display"`
	ImageWidth  int     `json:"width"`
	ImageHeight int     `json:"height"`
	OriginX     float64 `json:"-"`
	OriginY     float64 `json:"-"`
	PointsW     float64 `json:"-"`
	PointsH     float64 `json:"-"`
	// Scale 是图上每个屏幕点有几个像素（图宽 / 屏幕的点宽）。
	Scale float64 `json:"scale"`
}

// SpaceFor 是显示器 d 在 maxWidth 下的截图坐标系：图宽 = min(像素宽, maxWidth)，高按比例取整。
// snapshot 和 input 都只用这一个函数，所以同样的 display 和 maxWidth 一定得到同一个坐标系。
func SpaceFor(d Display, maxWidth int) Space {
	if maxWidth <= 0 {
		maxWidth = DefaultMaxWidth
	}
	w := d.PixelWidth
	if w > maxWidth {
		w = maxWidth
	}
	if w < 1 {
		w = 1
	}
	h := 1
	if d.PixelWidth > 0 {
		h = int(math.Round(float64(d.PixelHeight) * float64(w) / float64(d.PixelWidth)))
	}
	if h < 1 {
		h = 1
	}
	s := Space{Display: d.Index, ImageWidth: w, ImageHeight: h, OriginX: d.X, OriginY: d.Y, PointsW: d.Width, PointsH: d.Height}
	if d.Width > 0 {
		s.Scale = math.Round(float64(w)/d.Width*10000) / 10000
	}
	return s
}

// ToPoint 把图上的像素 (x, y) 换成屏幕上的点（像素的中心）。图外的坐标是错。
func (s Space) ToPoint(x, y float64) (float64, float64, error) {
	if x < 0 || y < 0 || x >= float64(s.ImageWidth) || y >= float64(s.ImageHeight) {
		return 0, 0, Errorf(CodeInvalid, "(%.0f, %.0f) is outside the snapshot, which is %d x %d pixels", x, y, s.ImageWidth, s.ImageHeight)
	}
	px := s.OriginX + (x+0.5)*s.PointsW/float64(s.ImageWidth)
	py := s.OriginY + (y+0.5)*s.PointsH/float64(s.ImageHeight)
	return math.Round(px*100) / 100, math.Round(py*100) / 100, nil
}

// FromPoint 是 ToPoint 反过来：屏幕上的点 (x, y) 在图上的像素（可以在图外）。
func (s Space) FromPoint(x, y float64) (float64, float64) {
	if s.PointsW <= 0 || s.PointsH <= 0 {
		return 0, 0
	}
	px := (x - s.OriginX) * float64(s.ImageWidth) / s.PointsW
	py := (y - s.OriginY) * float64(s.ImageHeight) / s.PointsH
	return math.Round(px*100) / 100, math.Round(py*100) / 100
}

// DisplayAt 是包含点 (x, y) 的显示器；不在任何显示器上时取最近的那块。
func DisplayAt(displays []Display, x, y float64) (Display, bool) {
	best, bestDist := Display{}, math.Inf(1)
	for _, d := range displays {
		dx := math.Max(0, math.Max(d.X-x, x-(d.X+d.Width)))
		dy := math.Max(0, math.Max(d.Y-y, y-(d.Y+d.Height)))
		if dist := dx*dx + dy*dy; dist < bestDist {
			best, bestDist = d, dist
		}
	}
	return best, !math.IsInf(bestDist, 1)
}
