package screen

import (
	"bytes"
	"errors"
)

// 硬件编码器输出的 Annex B 码流在交给会话前统一整理：关键帧前面一定带 SPS、PPS，
// SPS 里写明不重排，控制端的解码器收到一帧就能出一帧。

var h264StartCode = []byte{0, 0, 0, 1}

const (
	nalIDR = 5
	nalSPS = 7
	nalPPS = 8
)

// splitNALs 拆出 Annex B 数据里的各个 NAL，不含起始码。
func splitNALs(data []byte) [][]byte {
	var out [][]byte
	next := bytes.Index(data, h264StartCode[1:])
	for next >= 0 {
		data = data[next+3:]
		next = bytes.Index(data, h264StartCode[1:])
		end := next
		if next < 0 {
			end = len(data)
		}
		out = append(out, bytes.TrimRight(data[:end], "\x00"))
	}
	return out
}

// h264AccessUnit 整理编码器的一次输出。parameters 是目前已知的 SPS、PPS（Annex B），
// 有些编码器只放在媒体类型里。回的 key 按码流判断，不依赖编码器打的标记。
func h264AccessUnit(data, parameters []byte) (unit []byte, key bool, err error) {
	var sps, pps, rest [][]byte
	collect := func(data []byte, picture bool) {
		for _, nal := range splitNALs(data) {
			if len(nal) == 0 {
				continue
			}
			switch kind := nal[0] & 0x1f; {
			case kind == nalSPS:
				sps = append(sps, nal)
			case kind == nalPPS:
				pps = append(pps, nal)
			case picture:
				key = key || kind == nalIDR
				rest = append(rest, nal)
			}
		}
	}
	collect(data, true)
	if len(rest) == 0 {
		return nil, false, errors.New("the encoder returned no picture")
	}
	if !key {
		return data, false, nil
	}
	if len(sps) == 0 || len(pps) == 0 {
		sps, pps = nil, nil
		collect(parameters, false)
	}
	if len(sps) == 0 || len(pps) == 0 {
		return nil, true, errors.New("the encoder returned no H.264 parameter sets")
	}
	unit = make([]byte, 0, len(data)+len(parameters)+64)
	add := func(nal []byte) { unit = append(append(unit, h264StartCode...), nal...) }
	// 访问单元分隔符（NAL 9）必须在最前面。
	if rest[0][0]&0x1f == 9 {
		add(rest[0])
		rest = rest[1:]
	}
	for _, nal := range sps {
		add(lowDelaySPS(nal))
	}
	for _, nal := range append(pps, rest...) {
		add(nal)
	}
	return unit, true, nil
}

// lowDelaySPS 在 SPS 的 VUI 里写明 max_num_reorder_frames = 0，缺颜色说明时补上 BT.709 有限范围。
// 没有这个字段时，解码器按最坏情况等后面几帧才输出，延迟多出几帧。编码器已经关掉 B 帧。
// 读不懂的 SPS 原样返回。语法见 H.264 第 7.3.2.1.1 节和附录 E.1。
func lowDelaySPS(nal []byte) []byte {
	if len(nal) < 5 {
		return nal
	}
	c := bitCopy{in: unescapeRBSP(nal[1:])}
	profile := c.u(8)
	c.u(16) // 约束标记和 level
	c.ue()  // seq_parameter_set_id
	switch profile {
	case 100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135:
		chroma := c.ue()
		if chroma == 3 {
			c.u(1)
		}
		c.ue() // 亮度、色度位深
		c.ue()
		c.u(1)
		if c.u(1) == 1 {
			lists := 8
			if chroma == 3 {
				lists = 12
			}
			for i := range lists {
				if c.u(1) == 1 {
					c.scalingList(i)
				}
			}
		}
	}
	c.ue() // log2_max_frame_num_minus4
	switch c.ue() {
	case 0:
		c.ue()
	case 1:
		c.u(1)
		c.se()
		c.se()
		n := c.ue()
		if n > 255 {
			return nal
		}
		for range n {
			c.se()
		}
	}
	references := c.ue()
	c.u(1)
	c.ue()           // 宽、高（宏块）
	c.ue()           //
	if c.u(1) == 0 { // frame_mbs_only_flag
		c.u(1)
	}
	c.u(1)
	if c.u(1) == 1 { // 裁剪
		for range 4 {
			c.ue()
		}
	}
	colour := func() {
		c.put(5, 3) // video_format：未指定
		c.put(0, 1) // 有限范围
		c.put(1, 1)
		c.put(1, 8) // BT.709 的基色、传输函数、矩阵
		c.put(1, 8)
		c.put(1, 8)
	}
	restriction := func() {
		c.put(1, 1)
		c.put(1, 1) // motion_vectors_over_pic_boundaries_flag
		c.putUE(2)  // 推断值：max_bytes_per_pic_denom、max_bits_per_mb_denom
		c.putUE(1)
		c.putUE(16) // 两个 log2_max_mv_length
		c.putUE(16)
		c.putUE(0) // max_num_reorder_frames
		c.putUE(max(1, references))
	}
	if c.skip(1) == 0 {
		c.put(1, 1)
		c.put(0, 2) // 宽高比、过扫描
		c.put(1, 1)
		colour()
		c.put(0, 5) // 色度位置、时间、两组 HRD、pic_struct
		restriction()
	} else {
		c.put(1, 1)
		if c.u(1) == 1 && c.u(8) == 255 { // 自定宽高比
			c.u(32)
		}
		if c.u(1) == 1 {
			c.u(1)
		}
		if c.skip(1) == 1 {
			c.put(1, 1)
			c.u(4)
			if c.u(1) == 1 {
				c.u(24)
			}
		} else {
			c.put(1, 1)
			colour()
		}
		if c.u(1) == 1 {
			c.ue()
			c.ue()
		}
		if c.u(1) == 1 { // 时间信息
			c.u(32)
			c.u(32)
			c.u(1)
		}
		nalHRD := c.u(1)
		if nalHRD == 1 {
			c.hrd()
		}
		vclHRD := c.u(1)
		if vclHRD == 1 {
			c.hrd()
		}
		if nalHRD|vclHRD == 1 {
			c.u(1)
		}
		c.u(1)
		if c.skip(1) == 1 {
			c.quiet = true
			c.u(1)
			for range 4 {
				c.ue()
			}
			reorder := c.ue()
			c.ue()
			c.quiet = false
			if !c.bad && reorder == 0 {
				return nal
			}
		}
		restriction()
	}
	if c.bad {
		return nal
	}
	c.put(1, 1) // rbsp_stop_one_bit
	return append([]byte{nal[0]}, escapeRBSP(c.out)...)
}

// bitCopy 边读边抄：读过的位原样写进 out，skip 和 quiet 除外。
type bitCopy struct {
	in    []byte
	pos   int
	out   []byte
	bits  int
	quiet bool
	bad   bool // 读过了头，或者数值不合语法
}

func (c *bitCopy) skip(n int) uint32 {
	var v uint32
	for range n {
		if c.pos >= len(c.in)*8 {
			c.bad = true
			return 0
		}
		v = v<<1 | uint32(c.in[c.pos/8]>>(7-c.pos%8)&1)
		c.pos++
	}
	return v
}

func (c *bitCopy) put(v uint32, n int) {
	for n--; n >= 0; n-- {
		if c.bits%8 == 0 {
			c.out = append(c.out, 0)
		}
		c.out[c.bits/8] |= byte(v>>n&1) << (7 - c.bits%8)
		c.bits++
	}
}

func (c *bitCopy) u(n int) uint32 {
	v := c.skip(n)
	if !c.quiet {
		c.put(v, n)
	}
	return v
}

// ue、se 是 Exp-Golomb 编码（第 9.1 节）。
func (c *bitCopy) ue() uint32 {
	zeros := 0
	for !c.bad && c.u(1) == 0 {
		if zeros++; zeros > 31 {
			c.bad = true
		}
	}
	if c.bad {
		return 0
	}
	return 1<<zeros - 1 + c.u(zeros)
}

func (c *bitCopy) putUE(v uint32) {
	n := 0
	for (v+1)>>n > 1 {
		n++
	}
	c.put(0, n)
	c.put(v+1, n+1)
}

func (c *bitCopy) se() int32 {
	v := c.ue()
	if v&1 == 1 {
		return int32(v/2) + 1
	}
	return -int32(v / 2)
}

func (c *bitCopy) scalingList(i int) {
	size := 16
	if i >= 6 {
		size = 64
	}
	last, next := int32(8), int32(8)
	for range size {
		if next != 0 {
			next = (last + c.se() + 256) % 256
		}
		if next != 0 {
			last = next
		}
	}
}

func (c *bitCopy) hrd() {
	n := c.ue()
	if n > 31 {
		c.bad = true
		return
	}
	c.u(8)
	for range n + 1 {
		c.ue()
		c.ue()
		c.u(1)
	}
	c.u(20)
}

// 第 7.4.1 节：NAL 里连续两个 0 之后插入的 3 不是数据。
func unescapeRBSP(p []byte) []byte {
	out := make([]byte, 0, len(p))
	zeros := 0
	for _, b := range p {
		if zeros >= 2 && b == 3 {
			zeros = 0
			continue
		}
		if b == 0 {
			zeros++
		} else {
			zeros = 0
		}
		out = append(out, b)
	}
	return out
}

func escapeRBSP(p []byte) []byte {
	out := make([]byte, 0, len(p)+4)
	zeros := 0
	for _, b := range p {
		if zeros >= 2 && b <= 3 {
			out = append(out, 3)
			zeros = 0
		}
		if b == 0 {
			zeros++
		} else {
			zeros = 0
		}
		out = append(out, b)
	}
	return out
}
