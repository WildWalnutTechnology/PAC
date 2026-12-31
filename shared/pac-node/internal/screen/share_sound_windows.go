package screen

import (
	"errors"
	"time"
	"unsafe"

	"github.com/wuzihuang/pac/pac-node/internal/screen/wire"
)

// audioclient.h, AudioSessionTypes.h. Both modes operate on eRender.
// LOOPBACK captures the default output only. No local microphone is opened.
var (
	iidAudioClient        = winGUID{0x1cb9ad4c, 0xdbfa, 0x4c32, [8]byte{0xb1, 0x78, 0xc2, 0xf5, 0x68, 0xa7, 0x03, 0xb2}}
	iidAudioCaptureClient = winGUID{0xc8adbd64, 0xe71e, 0x48a0, [8]byte{0xa4, 0xde, 0x18, 0x5c, 0x39, 0x5c, 0xd3, 0x17}}
	iidAudioRenderClient  = winGUID{0xf294acfc, 0x3146, 0x4483, [8]byte{0xa7, 0xbf, 0xad, 0xdc, 0xa7, 0xc2, 0x60, 0xe2}}
	errSoundStream        = errors.New("Windows audio output unavailable")
)

const (
	vtAudioInitialize    = 3
	vtAudioBufferSize    = 4
	vtAudioPadding       = 6
	vtAudioStart         = 10
	vtAudioStop          = 11
	vtAudioReset         = 12
	vtAudioService       = 14
	vtAudioGetBuffer     = 3
	vtAudioReleaseBuffer = 4
	vtAudioNextPacket    = 5
	audioLoopback        = 0x00020000
	audioNoPersist       = 0x00080000
	audioDefaultQuality  = 0x08000000
	audioAutoConvert     = 0x80000000
	audioSilent          = 0x2
	soundRate            = 24000
)

type winWaveFormat struct {
	tag, channels        uint16
	rate, bytesPerSecond uint32
	align, bits, extra   uint16
}

type winSoundEndpoint struct {
	id              string
	mode            soundMode
	leave           func()
	client, service *comObject
	frames          uint32
	started         bool
}

func defaultOutputID() string {
	var current string
	if err := withOutputDevice("", func(id string, _ *comObject) error { current = id; return nil }); err != nil {
		return ""
	}
	return current
}

func openWindowsSound(mode soundMode, id string) (soundEndpoint, error) {
	if id == "" || mode != soundSystem && mode != soundMicrophone || unsafe.Sizeof(uintptr(0)) != 8 {
		return nil, errSoundStream
	}
	leave, err := enterCOM()
	if err != nil {
		return nil, err
	}
	e := &winSoundEndpoint{leave: leave, id: id, mode: mode}
	err = withOutputDevice("", func(current string, device *comObject) error {
		if current != id {
			return errSoundStream
		}
		const inProcess = 1
		return comError("Activate IAudioClient", device.call(vtAudioActivate, uintptr(unsafe.Pointer(&iidAudioClient)), inProcess, 0, uintptr(unsafe.Pointer(&e.client))))
	})
	if err == nil && e.client != nil {
		err = e.initialize()
	}
	if err != nil || e.service == nil {
		e.close()
		if err == nil {
			err = errSoundStream
		}
		return nil, err
	}
	return e, nil
}

func (e *winSoundEndpoint) initialize() error {
	// Let the shared-mode audio engine perform channel mixing and rate conversion.
	// The only samples crossing the link are signed little-endian 24 kHz mono.
	format := winWaveFormat{tag: 1, channels: 1, rate: soundRate, bytesPerSecond: 2 * soundRate, align: 2, bits: 16}
	flags := uintptr(audioNoPersist | audioAutoConvert | audioDefaultQuality)
	iid := &iidAudioRenderClient
	if e.mode == soundSystem {
		flags |= audioLoopback
		iid = &iidAudioCaptureClient
	}
	const shared = 0
	const duration = 40 * 10000 // 40 ms in 100-nanosecond units
	if err := comError("IAudioClient.Initialize", e.client.call(vtAudioInitialize, shared, flags, duration, 0, uintptr(unsafe.Pointer(&format)), 0)); err != nil {
		return err
	}
	if err := comError("IAudioClient.GetBufferSize", e.client.call(vtAudioBufferSize, uintptr(unsafe.Pointer(&e.frames)))); err != nil {
		return err
	}
	if e.frames == 0 || e.frames > soundRate || e.mode == soundMicrophone && e.frames < MicrophonePacketBytes/2 {
		return errSoundStream
	}
	if err := comError("IAudioClient.GetService", e.client.call(vtAudioService, uintptr(unsafe.Pointer(iid)), uintptr(unsafe.Pointer(&e.service)))); err != nil {
		return err
	}
	return nil
}

func (e *winSoundEndpoint) start() error {
	if e.service == nil || e.started {
		return errSoundStream
	}
	if err := comError("IAudioClient.Start", e.client.call(vtAudioStart)); err != nil {
		return err
	}
	e.started = true
	return nil
}

func (e *winSoundEndpoint) current() bool {
	return e.id != "" && defaultOutputID() == e.id
}

func (e *winSoundEndpoint) read() ([]byte, error) {
	if e.mode != soundSystem || !e.started {
		return nil, errSoundStream
	}
	var pending uint32
	if err := comError("IAudioCaptureClient.GetNextPacketSize", e.service.call(vtAudioNextPacket, uintptr(unsafe.Pointer(&pending)))); err != nil {
		return nil, err
	}
	if pending == 0 {
		return nil, nil
	}
	if pending > e.frames || pending > wire.MaxAudioBytes/2 {
		return nil, errSoundStream
	}
	var ptr *byte
	var n, flags uint32
	if err := comError("IAudioCaptureClient.GetBuffer", e.service.call(vtAudioGetBuffer, uintptr(unsafe.Pointer(&ptr)), uintptr(unsafe.Pointer(&n)), uintptr(unsafe.Pointer(&flags)), 0, 0)); err != nil {
		return nil, err
	}
	if n == 0 {
		return nil, nil
	}
	// The audio engine owns this pointer until ReleaseBuffer. Silence has no
	// backing data on some drivers. Do not forward device memory or queue silence.
	silent := flags&audioSilent != 0
	valid := n <= e.frames && n <= wire.MaxAudioBytes/2 && (silent || ptr != nil)
	var pcm []byte
	if valid && !silent {
		pcm = append([]byte(nil), unsafe.Slice(ptr, int(n)*2)...)
	}
	if err := comError("IAudioCaptureClient.ReleaseBuffer", e.service.call(vtAudioReleaseBuffer, uintptr(n))); err != nil {
		return nil, err
	}
	if !valid {
		return nil, errSoundStream
	}
	return pcm, nil
}

func (e *winSoundEndpoint) play(p MicrophonePacket, valid func() bool) error {
	if e.mode != soundMicrophone || !e.started || len(p.PCM) != MicrophonePacketBytes {
		return errSoundStream
	}
	var queued uint32
	if err := comError("IAudioClient.GetCurrentPadding", e.client.call(vtAudioPadding, uintptr(unsafe.Pointer(&queued)))); err != nil {
		return err
	}
	const frames = MicrophonePacketBytes / 2
	if queued > e.frames {
		return errSoundStream
	}
	wait := time.Duration(queued) * time.Second / soundRate
	if e.frames-queued < frames || p.PlaybackBudget(time.Now()) <= wait {
		return nil
	}
	var ptr *byte
	if err := comError("IAudioRenderClient.GetBuffer", e.service.call(vtAudioGetBuffer, frames, uintptr(unsafe.Pointer(&ptr)))); err != nil {
		return err
	}
	if ptr == nil {
		e.service.call(vtAudioReleaseBuffer, 0, 0)
		return errSoundStream
	}
	copy(unsafe.Slice(ptr, MicrophonePacketBytes), p.PCM)
	// A revocation or mute during the native call discards this buffer.
	if !valid() || p.PlaybackBudget(time.Now()) <= wait {
		return comError("discard audio", e.service.call(vtAudioReleaseBuffer, 0, 0))
	}
	return comError("IAudioRenderClient.ReleaseBuffer", e.service.call(vtAudioReleaseBuffer, frames, 0))
}

func (e *winSoundEndpoint) close() {
	if e.started {
		e.client.call(vtAudioStop)
		e.client.call(vtAudioReset)
		e.started = false
	}
	drop(&e.service)
	drop(&e.client)
	if e.leave != nil {
		e.leave()
		e.leave = nil
	}
}
