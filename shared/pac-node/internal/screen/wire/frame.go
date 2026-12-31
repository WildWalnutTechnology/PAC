// Package wire contains the protocol-2 frame types and sizes shared by
// capture hosts and controllers. Importing it never links a desktop backend.
package wire

import (
	"fmt"
	"slices"
)

// 协议 2 的帧（pac-node/docs/screen-protocol-v2.md 第 3 节）：type:u8 | length:u32BE | payload。
const (
	FrameControl    byte = 0x01
	FrameVideo      byte = 0x02
	FrameClipboard  byte = 0x03
	FrameAudio      byte = 0x04
	FrameMicrophone byte = 0x05
	// FrameImage 是图片剪贴板的一段：id:u8 | flags:u8 | PNG 数据。分段发，才不会挡住输入和画面。
	FrameImage byte = 0x06

	MaxControlBytes   = 64 << 10
	MaxVideoBytes     = 8 << 20
	MaxClipboardBytes = 1 << 20
	MaxAudioBytes     = 4096
	MicrophoneBytes   = 960
	ImageHeaderBytes  = 2
	ImageChunkBytes   = 32 << 10
	MaxImageBytes     = ImageHeaderBytes + ImageChunkBytes
	// MaxClipboardImage 是一张图片全部分段加起来的上限。
	MaxClipboardImage = 8 << 20
	// ImageWindow 是没有收到 image_ack 时最多发出的分段数。
	ImageWindow = 4
	ImageFirst  = 1
	ImageLast   = 2
)

func Limit(t byte) int {
	switch t {
	case FrameControl:
		return MaxControlBytes
	case FrameVideo:
		return MaxVideoBytes
	case FrameClipboard:
		return MaxClipboardBytes
	case FrameAudio:
		return MaxAudioBytes
	case FrameMicrophone:
		return MicrophoneBytes
	case FrameImage:
		return MaxImageBytes
	}
	return 0
}

// Validate the direction and length before allocating a payload.
func Validate(t byte, n uint32, accept ...byte) error {
	limit := Limit(t)
	if limit == 0 || !slices.Contains(accept, t) {
		return fmt.Errorf("unexpected screen frame type 0x%02x", t)
	}
	if t == FrameMicrophone && n != MicrophoneBytes {
		return fmt.Errorf("invalid microphone packet size")
	}
	if uint64(n) > uint64(limit) {
		return fmt.Errorf("screen frame type 0x%02x exceeds %d bytes", t, limit)
	}
	return nil
}
