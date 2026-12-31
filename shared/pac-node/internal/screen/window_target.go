package screen

import (
	"math"
	"strconv"
	"strings"
)

// 共享单个窗口（screen-protocol-v2 第 2 节 --window）：窗口用 `screen windows` 的 id，
// 也可以写程序名、标题里的字，或者下面这几个模拟器的别名。
var windowAliases = map[string]func(Window) bool{
	"ios-simulator": func(w Window) bool { return w.App == "Simulator" },
	"android-emulator": func(w Window) bool {
		return strings.HasPrefix(w.App, "qemu-system") || strings.EqualFold(w.App, "Android Emulator") ||
			strings.HasPrefix(w.Title, "Android Emulator")
	},
}

// MaxWindowQuery 是 --window 参数最长多少字节。
const MaxWindowQuery = 200

// ValidWindowQuery 只检查语法：非空、不太长、没有控制字符。
func ValidWindowQuery(q string) bool {
	if q == "" || len(q) > MaxWindowQuery || strings.TrimSpace(q) != q {
		return false
	}
	for _, r := range q {
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	return true
}

// MatchWindow 在 windows（最前面的在前）里找 query 指的窗口：id、别名、程序名（先全等后包含）、
// 标题里的字。同样匹配的取最前面那个。
func MatchWindow(windows []Window, query string) (Window, error) {
	q := strings.TrimSpace(query)
	if q == "" {
		return Window{}, Errorf(CodeInvalid, "window is empty")
	}
	if id, err := strconv.ParseUint(q, 10, 32); err == nil {
		for _, w := range windows {
			if w.ID == uint32(id) {
				return w, nil
			}
		}
		return Window{}, Errorf(CodeInvalid, "window %d is not on screen", id)
	}
	lower := strings.ToLower(q)
	rules := []func(Window) bool{}
	if alias, ok := windowAliases[lower]; ok {
		rules = append(rules, alias)
	} else {
		rules = append(rules,
			func(w Window) bool { return strings.EqualFold(w.App, q) },
			func(w Window) bool { return strings.Contains(strings.ToLower(w.App), lower) },
			func(w Window) bool { return strings.Contains(strings.ToLower(w.Title), lower) },
		)
	}
	for _, rule := range rules {
		for _, w := range windows {
			if w.Points.Width >= 2 && w.Points.Height >= 2 && rule(w) {
				return w, nil
			}
		}
	}
	return Window{}, Errorf(CodeInvalid, "no window on screen matches %q", q)
}

// WindowTarget 把窗口当成一块「显示器」：编号、ID、缩放取它所在的那块屏，位置和大小是窗口自己的。
// 坐标映射（input）和编码尺寸因此照常工作。窗口跨屏时取重叠面积最大的那块。
func WindowTarget(displays []Display, w Window) (Display, error) {
	best, area := -1, 0.0
	for i, d := range displays {
		ix := math.Min(d.X+d.Width, w.Points.X+w.Points.Width) - math.Max(d.X, w.Points.X)
		iy := math.Min(d.Y+d.Height, w.Points.Y+w.Points.Height) - math.Max(d.Y, w.Points.Y)
		if ix > 0 && iy > 0 && ix*iy > area {
			best, area = i, ix*iy
		}
	}
	if best < 0 || w.Points.Width < 2 || w.Points.Height < 2 {
		return Display{}, Errorf(CodeInvalid, "window %d is not on any display", w.ID)
	}
	d := displays[best]
	scale := d.Scale
	if scale <= 0 {
		scale = 1
	}
	return Display{
		Index: d.Index, ID: d.ID, Main: d.Main,
		X: w.Points.X, Y: w.Points.Y, Width: w.Points.Width, Height: w.Points.Height,
		PixelWidth: int(math.Round(w.Points.Width * scale)), PixelHeight: int(math.Round(w.Points.Height * scale)),
		Scale: scale,
	}, nil
}
