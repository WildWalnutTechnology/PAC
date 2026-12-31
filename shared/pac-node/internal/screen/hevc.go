package screen

import (
	"errors"
	"fmt"
	"math/bits"
	"strings"
)

// HEVCCodecString 按关键帧里 SPS 的 profile_tier_level 写 WebCodecs 要的 hev1 串
// （ISO/IEC 14496-15 附录 E）。参数集在码流里，所以是 hev1 而不是 hvc1。
func HEVCCodecString(data []byte) string {
	sps := unescapeNAL(hevcSPS(data))
	// NAL 头 2 字节、sps 起始 1 字节，之后 12 字节是 profile_tier_level 的定长部分。
	if len(sps) < 15 {
		return "hev1.1.6.L153.B0"
	}
	ptl := sps[3:15]
	space := [...]string{"", "A", "B", "C"}[ptl[0]>>6]
	tier := "L"
	if ptl[0]&0x20 != 0 {
		tier = "H"
	}
	compat := uint32(ptl[1])<<24 | uint32(ptl[2])<<16 | uint32(ptl[3])<<8 | uint32(ptl[4])
	var b strings.Builder
	fmt.Fprintf(&b, "hev1.%s%d.%X.%s%d", space, ptl[0]&0x1f, bits.Reverse32(compat), tier, ptl[11])
	constraints := ptl[5:11]
	for len(constraints) > 0 && constraints[len(constraints)-1] == 0 {
		constraints = constraints[:len(constraints)-1]
	}
	for _, c := range constraints {
		fmt.Fprintf(&b, ".%X", c)
	}
	return b.String()
}

// HEVC444 核对关键帧的 SPS 确实是 8 位 4:4:4。只看输出，不从编码器的设置推断。
func HEVC444(data []byte) bool {
	sps := unescapeNAL(hevcSPS(data))
	// 没有时域子层时 profile_tier_level 只有 12 字节，后面紧跟 sps_id = 0（1）和 chroma_format_idc = 3（00100）。
	return len(sps) > 15 && sps[2]>>1&7 == 0 && sps[3]&0x1f == 4 && sps[15]>>2 == 0b100100 && sps[8]&2 != 0
}

func hevcSPS(data []byte) []byte {
	const typeSPS = 33
	for i := 0; i+3 < len(data); i++ {
		if data[i] == 0 && data[i+1] == 0 && data[i+2] == 1 && data[i+3]>>1&0x3f == typeSPS {
			return data[i+3 : min(len(data), i+3+64)]
		}
	}
	return nil
}

// unescapeNAL 去掉防竞争字节（00 00 03 里的 03）。
func unescapeNAL(p []byte) []byte {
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

// hevcAccessUnit validates the Media Foundation Annex B output. Re-attach
// parameter sets omitted on later keyframes so a new decoder can start there.
func hevcAccessUnit(data, parameters []byte, cached *[3][]byte) ([]byte, bool, error) {
	var sets [3][]byte
	var key, picture bool
	var rest [][]byte
	for _, nal := range splitNALs(data) {
		if len(nal) < 2 || nal[0]&0x80 != 0 || nal[1]&7 == 0 {
			return nil, false, errHEVC
		}
		kind := nal[0] >> 1 & 63
		if kind >= 32 && kind <= 34 {
			sets[kind-32] = nal
			continue
		}
		if kind < 32 {
			picture = true
			if kind >= 16 && kind <= 21 {
				key = true
			}
		}
		rest = append(rest, nal)
	}
	if !picture {
		return nil, false, errHEVC
	}
	if !key {
		return data, false, nil
	}
	if len(parameters) > 0 {
		for _, nal := range splitNALs(parameters) {
			if len(nal) < 2 {
				continue
			}
			kind := nal[0] >> 1 & 63
			if kind >= 32 && kind <= 34 && sets[kind-32] == nil {
				sets[kind-32] = nal
			}
		}
	}
	out := make([]byte, 0, len(data)+len(parameters)+32)
	for i, set := range sets {
		if set != nil {
			cached[i] = append(cached[i][:0], set...)
		}
		if len(cached[i]) < 3 || i == 1 && len(unescapeNAL(cached[i])) < 15 {
			return nil, false, errHEVC
		}
		out = append(out, h264StartCode...)
		out = append(out, cached[i]...)
	}
	for _, nal := range rest {
		out = append(out, h264StartCode...)
		out = append(out, nal...)
	}
	return out, true, nil
}

var errHEVC = errors.New("incomplete HEVC access unit")

// HEVCMain10 verifies the 4:2:0 sampling and both component bit depths in
// the keyframe SPS. A Main10-capable encoder is also allowed to output 8 bits.
func HEVCMain10(data []byte) bool {
	sps := unescapeNAL(hevcSPS(data))
	if len(sps) < 16 || sps[3]&31 != 2 {
		return false
	}
	layers := int(sps[2] >> 1 & 7)
	if layers > 6 {
		return false
	}
	c := bitCopy{in: sps[15:], quiet: true}
	if layers > 0 {
		var profile, level [6]bool
		for i := range layers {
			profile[i] = c.skip(1) != 0
			level[i] = c.skip(1) != 0
		}
		c.skip(2 * (8 - layers))
		for i := range layers {
			if profile[i] {
				c.skip(88)
			}
			if level[i] {
				c.skip(8)
			}
		}
	}
	if c.ue() > 15 || c.ue() != 1 || c.ue() == 0 || c.ue() == 0 {
		return false
	}
	if c.skip(1) != 0 {
		for range 4 {
			c.ue()
		}
	}
	return c.ue() == 2 && c.ue() == 2 && !c.bad
}
