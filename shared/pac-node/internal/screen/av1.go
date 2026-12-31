package screen

import (
	"encoding/binary"
	"errors"
	"fmt"
)

// The low-latency encoder produces one visible picture per sample in AV1
// low-overhead OBU format. Do not guess the profile or mark an intra-only
// frame as a random access point. WebCodecs needs the sequence header in-band.
var errAV1 = errors.New("unsupported or incomplete AV1 temporal unit")

type av1Unit struct {
	header    []byte // complete sequence header OBU
	codec     string
	key       bool
	picture   bool
	delimiter int
}

// AV1 section 5.5.1, through the first two flags of color_config(). The
// hardware input is NV12. Reject still pictures, monochrome and non-8-bit
// output instead of promising a profile the controller did not negotiate.
func av1Sequence(payload []byte) string {
	c := bitCopy{in: payload, quiet: true}
	if c.skip(3) != 0 || c.skip(2) != 0 {
		return ""
	}
	var delay int
	if c.skip(1) != 0 {
		c.skip(64)
		if c.skip(1) != 0 {
			c.ue()
		}
		if c.skip(1) != 0 {
			delay = int(c.skip(5)) + 1
			c.skip(32 + 5 + 5)
		}
	}
	display := c.skip(1) != 0
	count := int(c.skip(5)) + 1
	var level uint32
	tier := "M"
	for i := 0; i < count; i++ {
		c.skip(12)
		l := c.skip(5)
		high := l > 7 && c.skip(1) != 0
		if i == 0 {
			level = l
			if high {
				tier = "H"
			}
		}
		if delay != 0 && c.skip(1) != 0 {
			c.skip(2*delay + 1)
		}
		if display && c.skip(1) != 0 {
			c.skip(4)
		}
	}
	w, h := c.skip(4), c.skip(4)
	c.skip(int(w + h + 2))
	if c.skip(1) != 0 {
		c.skip(7)
	}
	c.skip(7) // superblock, intra filters, interintra, masked compound, warped motion, dual filter
	hint := c.skip(1) != 0
	if hint {
		c.skip(2)
	}
	if c.skip(1) != 0 || c.skip(1) != 0 {
		if c.skip(1) == 0 {
			c.skip(1)
		}
	}
	if hint {
		c.skip(3)
	}
	c.skip(3) // super-res, CDEF, restoration
	if c.skip(2) != 0 || c.bad || (level > 23 && level != 31) {
		return ""
	}
	return fmt.Sprintf("av01.0.%02d%s.08", level, tier)
}

func parseAV1(data []byte) (av1Unit, error) {
	var u av1Unit
	var split, tiles bool
	for count := 0; len(data) > 0; count++ {
		if count >= 1024 || data[0]&0x83 != 2 {
			return av1Unit{}, errAV1
		}
		kind := data[0] >> 3 & 15
		off := 1
		if data[0]&4 != 0 {
			if len(data) < 2 || data[1]&7 != 0 {
				return av1Unit{}, errAV1
			}
			off++
		}
		size, n := binary.Uvarint(data[off:])
		if n <= 0 || n > 8 || size > uint64(len(data)-off-n) {
			return av1Unit{}, errAV1
		}
		off += n
		end := off + int(size)
		p := data[off:end]
		switch kind {
		case 1:
			if u.picture || u.header != nil || size > 4096 {
				return av1Unit{}, errAV1
			}
			u.codec = av1Sequence(p)
			if u.codec == "" {
				return av1Unit{}, errAV1
			}
			u.header = data[:end]
		case 2:
			if count != 0 || size != 0 {
				return av1Unit{}, errAV1
			}
			u.delimiter = end
		case 3, 6:
			// show_existing_frame must be 0 and show_frame must be 1. Hidden
			// frames and extra pictures would violate one input = one timestamp.
			if u.picture || len(p) == 0 || p[0]&0x90 != 0x10 {
				return av1Unit{}, errAV1
			}
			u.picture = true
			u.key = p[0]&0x60 == 0
			split = kind == 3
		case 4:
			if !split || len(p) == 0 {
				return av1Unit{}, errAV1
			}
			tiles = true
		case 5, 15: // metadata, padding
		default:
			return av1Unit{}, errAV1
		}
		data = data[end:]
	}
	if split && !tiles {
		return av1Unit{}, errAV1
	}
	return u, nil
}

// AV1CodecString returns a codec string only for a self-contained keyframe.
func AV1CodecString(data []byte) string {
	u, err := parseAV1(data)
	if err != nil || !u.key {
		return ""
	}
	return u.codec
}

func av1AccessUnit(data, parameters []byte, cached *[]byte) ([]byte, bool, error) {
	u, err := parseAV1(data)
	if err != nil || !u.picture {
		return nil, false, errAV1
	}
	if u.header != nil {
		*cached = append((*cached)[:0], u.header...)
	} else if u.key {
		if len(*cached) == 0 {
			if len(parameters) > 4 && parameters[0] == 0x81 {
				parameters = parameters[4:]
			} // av1C
			config, err := parseAV1(parameters)
			if err != nil || config.header == nil {
				return nil, false, errAV1
			}
			*cached = append([]byte(nil), config.header...)
		}
		// The temporal delimiter, when present, must still lead the unit.
		output := make([]byte, 0, len(data)+len(*cached))
		output = append(output, data[:u.delimiter]...)
		output = append(output, *cached...)
		data = append(output, data[u.delimiter:]...)
	}
	return data, u.key, nil
}
