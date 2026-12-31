package screen

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/jpeg"
	"time"
)

type jpegEncoder struct {
	seq, keyframe uint64
	sent          time.Time
	last          []byte
}

func (e *jpegEncoder) Encode(img *image.RGBA, cfg StreamConfig) ([]byte, bool, error) {
	if cfg.JPEGQuality != 1 {
		e.Close()
		q := int(cfg.JPEGQuality*100 + 0.5)
		data, err := EncodeJPEG(img, q)
		return data, true, err
	}
	// Unlike ScreenCaptureKit, the polled capturer returns a full image for
	// every tick even when nothing changed. An identical 4:4:4 frame would
	// otherwise consume the bitrate budget just by looking at a static page.
	// Keep only packed images. An occasional refresh covers a lost picture.
	packed := img.Stride == img.Rect.Dx()*4 && len(img.Pix) == img.Stride*img.Rect.Dy()
	if packed && e.seq == cfg.Seq && e.keyframe == cfg.Keyframe &&
		time.Since(e.sent) < 2*time.Second && bytes.Equal(img.Pix, e.last) {
		return nil, false, nil
	}
	data := encodeJPEG444(img, cfg.MaxBytes)
	if packed && len(data) > 0 {
		e.seq, e.keyframe, e.sent = cfg.Seq, cfg.Keyframe, time.Now()
		e.last = append(e.last[:0], img.Pix...)
	} else {
		e.Close()
	}
	return data, true, nil
}

func (e *jpegEncoder) Close() { *e = jpegEncoder{} }

// The Go color encoder always subsamples chroma. Its gray encoder preserves
// every sample, so use three non-interleaved sequential scans (T.81, B.2).
// Each starts with a fresh DC predictor. All three use the same luminance
// tables. These bytes come only from image/jpeg, never from a peer.
func encodeJPEG444(src *image.RGBA, limit int) []byte {
	w, h := src.Rect.Dx(), src.Rect.Dy()
	if w <= 0 || h <= 0 || w > 1920 || h > 1920 || limit <= 0 {
		return nil
	}
	planes := image.NewYCbCr(image.Rect(0, 0, w, h), image.YCbCrSubsampleRatio444)
	for y := range h {
		row := src.Pix[y*src.Stride:][:w*4]
		for x := range w {
			i, j := x*4, y*w+x
			planes.Y[j], planes.Cb[j], planes.Cr[j] = color.RGBToYCbCr(row[i], row[i+1], row[i+2])
		}
	}
	var encoded bytes.Buffer
	var header, out []byte
	for i, pix := range [][]byte{planes.Y, planes.Cb, planes.Cr} {
		encoded.Reset()
		gray := image.Gray{Pix: pix, Stride: w, Rect: planes.Rect}
		if jpeg.Encode(&encoded, &gray, &jpeg.Options{Quality: 100}) != nil {
			return nil
		}
		frame, scan := grayJPEGScan(encoded.Bytes(), w, h)
		if frame == nil {
			return nil
		}
		if i == 0 {
			header = frame
			out = append(out, frame...)
		} else if !bytes.Equal(header, frame) {
			return nil
		}
		if len(out)+len(scan)+2 > limit {
			return nil
		}
		scan[5] = byte(i + 1) // SOS component selector: Y, Cb, Cr
		out = append(out, scan...)
	}
	return append(out, 0xff, 0xd9)
}

// Keep the quantization and Huffman tables as-is. Expand only the SOF0
// component list. The returned scan aliases data. A different encoder layout
// disables this optional mode.
func grayJPEGScan(data []byte, w, h int) (frame, scan []byte) {
	if len(data) < 4 || data[0] != 0xff || data[1] != 0xd8 || data[len(data)-2] != 0xff || data[len(data)-1] != 0xd9 {
		return nil, nil
	}
	frame, data = []byte{0xff, 0xd8}, data[2:len(data)-2]
	sof, dqt, dht := false, false, false
	for len(data) >= 4 && data[0] == 0xff {
		n := int(binary.BigEndian.Uint16(data[2:4])) + 2
		if n < 4 || n > len(data) {
			return nil, nil
		}
		switch data[1] {
		case 0xdb, 0xc4:
			dqt, dht = dqt || data[1] == 0xdb, dht || data[1] == 0xc4
			frame = append(frame, data[:n]...)
		case 0xc0:
			if sof || n != 13 || data[4] != 8 || int(binary.BigEndian.Uint16(data[5:7])) != h ||
				int(binary.BigEndian.Uint16(data[7:9])) != w || !bytes.Equal(data[9:n], []byte{1, 1, 0x11, 0}) {
				return nil, nil
			}
			sof = true
			frame = append(frame, 0xff, 0xc0, 0, 17, 8, data[5], data[6], data[7], data[8], 3,
				1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0)
		case 0xda:
			if !sof || !dqt || !dht || n != 10 || len(data) <= n ||
				!bytes.Equal(data[4:n], []byte{1, 1, 0, 0, 63, 0}) {
				return nil, nil
			}
			return frame, data
		default:
			return nil, nil
		}
		data = data[n:]
	}
	return nil, nil
}

func probePolledJPEG444() bool {
	img := image.NewRGBA(image.Rect(0, 0, 32, 32))
	for y := range 32 {
		for x := range 32 {
			i := img.PixOffset(x, y)
			img.Pix[i+2*((x^y)&1)], img.Pix[i+3] = 255, 255
		}
	}
	return verifyJPEG444Probe(encodeJPEG444(img, 16<<10))
}
