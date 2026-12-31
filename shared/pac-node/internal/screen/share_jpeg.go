package screen

import (
	"bytes"
	"encoding/binary"
	"image/jpeg"
)

// JPEG444 checks the SOF in a local encoder's output. Never infer chroma
// sampling from a quality setting: the mapping may change across OS releases.
func JPEG444(data []byte, width, height int) bool {
	if len(data) < 2 || data[0] != 0xff || data[1] != 0xd8 {
		return false
	}
	for data = data[2:]; len(data) >= 4 && data[0] == 0xff; {
		if data[1] == 0xff {
			data = data[1:]
			continue
		}
		n := int(binary.BigEndian.Uint16(data[2:4]))
		if n < 2 || n > len(data)-2 {
			return false
		}
		switch data[1] {
		case 0xc0, 0xc2: // baseline or progressive, three 8-bit components
			return n == 17 && data[4] == 8 && data[9] == 3 &&
				int(binary.BigEndian.Uint16(data[5:7])) == height &&
				int(binary.BigEndian.Uint16(data[7:9])) == width &&
				data[10] == 1 && data[11] == 0x11 && data[13] == 2 && data[14] == 0x11 &&
				data[16] == 3 && data[17] == 0x11
		case 0xdb, 0xc4, 0xdd, 0xfe: // tables, restart interval or comment
		default:
			if data[1] < 0xe0 || data[1] > 0xef {
				return false // no SOF before SOS/EOI, or an unsupported frame type
			}
		}
		data = data[n+2:]
	}
	return false
}

// Check the actual contrast of the 32-pixel red/blue checker, not just the SOF.
func verifyJPEG444Probe(data []byte) bool {
	if !JPEG444(data, 32, 32) {
		return false
	}
	img, err := jpeg.Decode(bytes.NewReader(data))
	if err != nil {
		return false
	}
	for y := range 32 {
		for x := range 32 {
			r, _, b, _ := img.At(x, y).RGBA()
			if (x^y)&1 != 0 {
				r, b = b, r
			}
			if int(r)-int(b) < 128*257 {
				return false
			}
		}
	}
	return true
}
