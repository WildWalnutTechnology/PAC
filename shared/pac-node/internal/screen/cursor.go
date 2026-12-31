package screen

// CursorShape 是系统光标此刻的形状。ID 是图像内容和热点的哈希：变了才带 PNG，
// 没变的轮询不必重编码。Width、Height、HotX、HotY 都是点（和 CSS 像素一致）；
// PNG 是最高分辨率的位图（视网膜上通常是 2x）。
type CursorShape struct {
	ID            uint64
	PNG           []byte
	Width, Height float64
	HotX, HotY    float64
}

// CursorSource 轮询系统光标。last 是上一次返回的 ID：形状没变时实现可以不填 PNG，
// 让没变化的轮询保持便宜。
type CursorSource interface {
	Current(last uint64) (CursorShape, error)
}
