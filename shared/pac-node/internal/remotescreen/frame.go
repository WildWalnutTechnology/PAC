package remotescreen

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"

	"github.com/wuzihuang/pac/pac-node/internal/screen"
	"github.com/wuzihuang/pac/pac-node/internal/screen/wire"
)

const (
	FrameControl      = wire.FrameControl
	FrameVideo        = wire.FrameVideo
	FrameClipboard    = wire.FrameClipboard
	FrameAudio        = wire.FrameAudio
	FrameMicrophone   = wire.FrameMicrophone
	FrameImage        = wire.FrameImage
	MaxControlBytes   = wire.MaxControlBytes
	MaxVideoBytes     = wire.MaxVideoBytes
	MaxClipboardBytes = wire.MaxClipboardBytes
	MaxAudioBytes     = wire.MaxAudioBytes
	MicrophoneBytes   = wire.MicrophoneBytes

	// VideoHeaderBytes：codec:u8 | flags:u8 | width:u16 | height:u16 | captureMs:u64。
	VideoHeaderBytes = 14
	// MaxVideoData 是视频 payload 里编码数据最多多少字节。
	MaxVideoData = MaxVideoBytes - VideoHeaderBytes
)

// ProtocolError 是对方违反了帧格式：收到的一方发 error 后结束会话。
type ProtocolError struct{ msg string }

func (e *ProtocolError) Error() string { return e.msg }

// ReadFrame 读一帧。accept 是这个方向允许的类型；不在其中、未知类型、超过上限都是 ProtocolError，
// 并且在读 payload 之前就判断，不会为超限的帧分配内存。
func ReadFrame(r io.Reader, accept ...byte) (byte, []byte, error) {
	var h [5]byte
	if _, err := io.ReadFull(r, h[:]); err != nil {
		if errors.Is(err, io.ErrUnexpectedEOF) {
			return 0, nil, &ProtocolError{"truncated screen frame"}
		}
		return 0, nil, err
	}
	t, n := h[0], binary.BigEndian.Uint32(h[1:])
	if err := wire.Validate(t, n, accept...); err != nil {
		return 0, nil, &ProtocolError{err.Error()}
	}
	payload := make([]byte, n)
	if _, err := io.ReadFull(r, payload); err != nil {
		if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
			return 0, nil, &ProtocolError{"truncated screen frame"}
		}
		return 0, nil, err
	}
	return t, payload, nil
}

// WriteFrame 写一帧；parts 连起来是 payload（视频帧的头和数据分开给，免得拷贝）。
func WriteFrame(w io.Writer, t byte, parts ...[]byte) error {
	n := 0
	for _, p := range parts {
		n += len(p)
	}
	limit := wire.Limit(t)
	if t == FrameMicrophone && n != MicrophoneBytes {
		return errors.New("invalid microphone packet size")
	}
	if limit == 0 || n > limit {
		return fmt.Errorf("screen frame type 0x%02x of %d bytes exceeds the limit", t, n)
	}
	h := make([]byte, 5)
	h[0] = t
	binary.BigEndian.PutUint32(h[1:], uint32(n))
	bufs := net.Buffers(append([][]byte{h}, parts...))
	_, err := bufs.WriteTo(w)
	return err
}

// VideoHeader 是视频 payload 的头。
type VideoHeader struct {
	Codec     screen.VideoCodec
	Key       bool
	Width     int
	Height    int
	CaptureMs int64
}

// EncodeVideoHeader 写出 14 字节的视频头。
func EncodeVideoHeader(v VideoHeader) ([]byte, error) {
	if v.Width < 1 || v.Height < 1 || v.Width > 0xffff || v.Height > 0xffff || v.CaptureMs < 0 {
		return nil, fmt.Errorf("invalid video frame %dx%d", v.Width, v.Height)
	}
	h := make([]byte, VideoHeaderBytes)
	h[0] = byte(v.Codec)
	if v.Key {
		h[1] = 1
	}
	binary.BigEndian.PutUint16(h[2:], uint16(v.Width))
	binary.BigEndian.PutUint16(h[4:], uint16(v.Height))
	binary.BigEndian.PutUint64(h[6:], uint64(v.CaptureMs))
	return h, nil
}

// DecodeVideo 拆开视频 payload。
func DecodeVideo(p []byte) (VideoHeader, []byte, error) {
	if len(p) < VideoHeaderBytes {
		return VideoHeader{}, nil, &ProtocolError{"short video frame"}
	}
	return VideoHeader{
		Codec:     screen.VideoCodec(p[0]),
		Key:       p[1]&1 != 0,
		Width:     int(binary.BigEndian.Uint16(p[2:])),
		Height:    int(binary.BigEndian.Uint16(p[4:])),
		CaptureMs: int64(binary.BigEndian.Uint64(p[6:])),
	}, p[VideoHeaderBytes:], nil
}
