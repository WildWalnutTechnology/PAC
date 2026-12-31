//go:build darwin && cgo

package screen

/*
#cgo CFLAGS: -fobjc-arc
#cgo LDFLAGS: -framework AppKit -framework ScreenCaptureKit -framework CoreImage -framework CoreMedia -framework CoreVideo -framework ImageIO -framework IOKit -framework Security -framework VideoToolbox -framework CoreAudio -framework AudioToolbox -framework Carbon
#cgo LDFLAGS: -framework UniformTypeIdentifiers
#include <stdint.h>
#include <stdlib.h>
#include "share_config_darwin.h"
int pac_virtual_owned(uint32_t display);
int pac_share_graphic_session(void);
int pac_share_display_asleep(void);
const char *pac_desktop_state(void);
int pac_login_field(const void *bytes, size_t length);
void pac_share_wake_display(void);
char *pac_share_languages(void);
void pac_share_set_labels(const char *messages);
int pac_share_h264_available(void);
int pac_share_hevc_available(void);
int pac_share_hdr_probe(void *output,int capacity);
int pac_share_hevc444_probe(void *output, int capacity);
int pac_share_jpeg_probe(void *output, int capacity);
char *pac_run_share(uintptr_t handle, const char *peer, int control, int bound, int trusted, int audioCapable, int askAudio, int microphoneCapable, int remotePrivacy, pac_share_config config);
void pac_share_configure(pac_share_config config);
void pac_share_microphone_frame(uint64_t id, void *data, int size, int64_t ttl);
void pac_share_microphone_stop(void);
*/
import "C"

import (
	"context"
	"errors"
	"os"
	"runtime"
	"runtime/cgo"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unsafe"
)

// AppKit needs the initial OS thread. Other pac-node commands do not run an application loop.
func init() {
	if len(os.Args) >= 3 && os.Args[1] == "screen" && os.Args[2] == "share" {
		runtime.LockOSThread()
	}
}

// ShareGraphicSession reports whether this process can present AppKit controls.
func ShareGraphicSession() bool { return C.pac_share_graphic_session() != 0 }

// DesktopState reports the current console session without capturing or waking it.
func DesktopState() string { return C.GoString(C.pac_desktop_state()) }

// NewDesktopUnlock is only called for a direct, whole-desktop control share.
// A remembered grant alone must not override the owner's screen switch.
func NewDesktopUnlock(identity ShareIdentity) *DesktopUnlock {
	if identity.SessionBinding() == "" || identity.StoreUnavailable || RequireOn(identity.ScreenConfigPath) != nil {
		return nil
	}
	grant, err := os.Stat(identity.ScreenConfigPath)
	if err != nil {
		return nil
	}
	// A switch off and on, including between two connections, requires fresh consent.
	state := func() string {
		current, err := os.Stat(identity.ScreenConfigPath)
		if err != nil || !os.SameFile(current, grant) || !current.ModTime().Equal(grant.ModTime()) ||
			RequireOn(identity.ScreenConfigPath) != nil {
			return "unavailable"
		}
		return DesktopState()
	}
	return &DesktopUnlock{
		Binding: identity.SessionBinding() + ":" + strconv.FormatInt(grant.ModTime().UnixNano(), 10),
		State:   state,
		Prepare: func() bool {
			return state() == "locked" && C.pac_login_field(nil, 0) != 0
		},
		Submit: func(value []byte) bool {
			return len(value) > 0 && state() == "locked" && C.pac_login_field(unsafe.Pointer(&value[0]), C.size_t(len(value))) != 0
		},
	}
}

// PrepareShareDisplay wakes a sleeping display only for an already approved
// live share. runShareSession rechecks approval before starting capture.
func PrepareShareDisplay(identity ShareIdentity, control bool) {
	if C.pac_share_display_asleep() == 0 {
		return
	}
	trust := openShareTrust(identity, "")
	if trust.allows(control) {
		C.pac_share_wake_display()
	}
}

// ShareCodecs 是这台设备能编的格式，按偏好排序：有硬件 H.264（VideoToolbox 低延迟模式）时它在前。
func ShareCodecs() []VideoCodec {
	if C.pac_share_h264_available() != 0 {
		return []VideoCodec{CodecH264, CodecJPEG}
	}
	return []VideoCodec{CodecJPEG}
}

// StartJPEG444Probe runs in parallel with authentication and capture startup.
// A slow or failed probe omits the option rather than delaying another codec.
func StartJPEG444Probe() func() bool {
	var available atomic.Bool
	go func() { available.Store(probeJPEG444()) }()
	return available.Load
}

// StartHEVCProbe asks the hardware encoder in the background, as StartJPEG444Probe does.
func StartHEVCProbe() func() bool {
	var available atomic.Bool
	go func() { available.Store(C.pac_share_hevc_available() != 0) }()
	return available.Load
}

// StartHDRProbe checks the hardware output, not just the advertised profile.
func StartHDRProbe() func() bool {
	var available atomic.Bool
	go func() { available.Store(HEVCMain10(probeHDR())) }()
	return available.Load
}

func probeHDR() []byte {
	data := make([]byte, 256<<10)
	n := int(C.pac_share_hdr_probe(unsafe.Pointer(&data[0]), C.int(len(data))))
	if n <= 0 {
		return nil
	}
	return data[:n]
}

// StartHEVC444Probe encodes one synthetic picture and checks the chroma format in its SPS.
func StartHEVC444Probe() func() bool {
	var available atomic.Bool
	go func() {
		data := make([]byte, 256<<10)
		n := int(C.pac_share_hevc444_probe(unsafe.Pointer(&data[0]), C.int(len(data))))
		available.Store(n > 0 && HEVC444(data[:n]))
	}()
	return available.Load
}

func probeJPEG444() bool {
	data := make([]byte, 16<<10)
	n := int(C.pac_share_jpeg_probe(unsafe.Pointer(&data[0]), C.int(len(data))))
	return n > 0 && n <= len(data) && verifyJPEG444Probe(data[:n])
}

type shareCallbacks struct {
	context              context.Context
	ready                func(bool)
	frame                func(Frame)
	audioPermission      func(bool)
	audio                func(uint64, []byte)
	audioPrompt          string
	microphonePermission func(bool)
	privacyPermission    func(bool)
	privacyState         func(bool, string)
	remoteEscape         func() bool
	busy                 func(refining bool) bool
	skipped              func()
	stop                 func()
	trust                *shareTrust
}

func cShareConfig(c StreamConfig) C.pac_share_config {
	var control, showsCursor C.int32_t
	if c.Control {
		control = 1
	}
	if c.ShowsCursor {
		showsCursor = 1
	}
	var hevc, privacy C.int32_t
	if c.HEVC {
		hevc = 1
	}
	if c.HDR {
		hevc = C.PAC_SHARE_HEVC_HDR
	} else if c.HEVC444 {
		hevc = C.PAC_SHARE_HEVC_444
	}
	if c.Privacy {
		privacy = 1
	}
	display := C.uint32_t(c.Display.ID)
	if c.Window != 0 {
		// A window share follows its window across displays; the display only places input.
		display = 0
	}
	var ownedVirtual C.int32_t
	if display != 0 && c.FPS == 60 && c.Codec == CodecH264 {
		ownedVirtual = C.int32_t(C.pac_virtual_owned(display))
	}
	return C.pac_share_config{
		owned_virtual: ownedVirtual,
		seq:           C.uint64_t(c.Seq), display: display, window: C.uint32_t(c.Window),
		width: C.int32_t(c.Width), height: C.int32_t(c.Height), fps: C.int32_t(max(1, c.FPS)),
		codec: C.int32_t(c.Codec), hevc: hevc, privacy: privacy, quality: C.double(c.JPEGQuality), bitrate: C.int32_t(c.BitrateKbps),
		idle_credit_ms: C.int32_t(c.IdleCreditMs),
		max_bytes:      C.int32_t(c.MaxBytes), control: control, shows_cursor: showsCursor,
		keyframe:      C.uint64_t(c.Keyframe),
		audio_id:      C.uint64_t(c.AudioID),
		microphone_id: C.uint64_t(c.MicrophoneID),
	}
}

var loadShareLabels = sync.OnceFunc(func() {
	languages := C.pac_share_languages()
	defer C.free(unsafe.Pointer(languages))
	messages := C.CString(string(shareMessages(strings.Split(C.GoString(languages), ","))))
	defer C.free(unsafe.Pointer(messages))
	C.pac_share_set_labels(messages)
})

// runShareSession runs a single locally approved session on the main goroutine. Callbacks must not block.
func runShareSession(ctx context.Context, s ShareSession) error {
	stop := sync.OnceFunc(s.Stop)
	defer stop()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if !slices.Contains(ShareCodecs(), s.Config.Codec) {
		return Errorf(CodeUnsupported, "codec %s is not available on this Mac", s.Config.Codec)
	}
	trust := openShareTrust(s.Identity, s.Peer)
	bound, trusted := C.int(0), C.int(0)
	if trust.id != "" || trust.screenApproved {
		bound = 1
	} else if s.Identity.StoreUnavailable || s.Identity.grantID() != "" {
		bound = -1
	}
	if trust.allows(s.Control) {
		trusted = 1
	}
	peer := s.Peer
	if s.Identity.grantID() != "" {
		peer += " · 控制端 " + s.Identity.Controller[:12]
	}
	var audioCapable, askAudio, microphoneCapable C.int
	var prompt string
	if s.Control && s.AudioPermission != nil && s.Audio != nil {
		prompt = audioPromptPath(s.Control, trusted != 0)
		if trusted == 0 || prompt != "" {
			audioCapable = 1
		}
		if takeAudioPrompt(prompt, time.Now()) {
			askAudio = 1
		}
	}
	if s.Control && s.MicrophonePermission != nil && s.Microphone != nil {
		microphoneCapable = 1
	}
	// -1: this session cannot offer it. The choice itself is made only in the local panel.
	remotePrivacy := C.int(-1)
	if s.Control && trust.id != "" && s.PrivacyPermission != nil && s.PrivacyState != nil {
		remotePrivacy = 0
		if remotePrivacyAllowed(trust.id) {
			remotePrivacy = 1
		}
	}
	h := cgo.NewHandle(shareCallbacks{
		context: ctx, ready: s.Ready, frame: s.Frame, busy: s.Blocked, skipped: s.Skipped, stop: stop, trust: &trust,
		audioPermission: s.AudioPermission, audio: s.Audio, audioPrompt: prompt,
		microphonePermission: s.MicrophonePermission,
		privacyPermission:    s.PrivacyPermission, privacyState: s.PrivacyState, remoteEscape: s.RemoteEscape,
	})
	defer h.Delete()
	label := C.CString(peer)
	defer C.free(unsafe.Pointer(label))
	var allowControl C.int
	if s.Control {
		allowControl = 1
	}
	// Later settings reach the AppKit session through the main queue.
	done := make(chan struct{})
	defer close(done)
	if s.Changes != nil {
		go func() {
			for {
				select {
				case c := <-s.Changes:
					C.pac_share_configure(cShareConfig(c))
				case packet := <-s.Microphone:
					if ttl := packet.PlaybackBudget(time.Now()); ttl > 0 && ctx.Err() == nil {
						C.pac_share_microphone_frame(C.uint64_t(packet.ID), unsafe.Pointer(&packet.PCM[0]), C.int(len(packet.PCM)), C.int64_t(ttl))
					}
				case <-ctx.Done():
					if microphoneCapable != 0 {
						C.pac_share_microphone_stop()
					}
					return
				case <-done:
					return
				}
			}
		}()
	}
	loadShareLabels()
	message := C.pac_run_share(C.uintptr_t(h), label, allowControl, bound, trusted, audioCapable, askAudio, microphoneCapable, remotePrivacy, cShareConfig(s.Config))
	if message == nil {
		return nil
	}
	defer C.free(unsafe.Pointer(message))
	return errors.New(C.GoString(message))
}

//export pac_share_cancelled
func pac_share_cancelled(h C.uintptr_t) C.int {
	if cgo.Handle(h).Value().(shareCallbacks).context.Err() != nil {
		return 1
	}
	return 0
}

//export pac_share_ready
func pac_share_ready(h C.uintptr_t, control C.int) {
	cgo.Handle(h).Value().(shareCallbacks).ready(control != 0)
}

//export pac_share_frame
func pac_share_frame(h C.uintptr_t, data unsafe.Pointer, size C.int, codec C.int, width C.int, height C.int, key C.int, captureMs C.int64_t, encodeUs C.int64_t, seq C.uint64_t) {
	cgo.Handle(h).Value().(shareCallbacks).frame(Frame{
		Seq: uint64(seq), Codec: VideoCodec(codec), Key: key != 0, Width: int(width), Height: int(height),
		CaptureMs: int64(captureMs), EncodeMs: float64(encodeUs) / 1000, Data: C.GoBytes(data, size),
	})
}

//export pac_share_busy
func pac_share_busy(h C.uintptr_t, refining C.int) C.int {
	if cgo.Handle(h).Value().(shareCallbacks).busy(refining != 0) {
		return 1
	}
	return 0
}

//export pac_share_skipped
func pac_share_skipped(h C.uintptr_t) {
	if skipped := cgo.Handle(h).Value().(shareCallbacks).skipped; skipped != nil {
		skipped()
	}
}

//export pac_share_audio_prompt
func pac_share_audio_prompt(h C.uintptr_t, ask C.int) C.int {
	cb := cgo.Handle(h).Value().(shareCallbacks)
	if cb.context.Err() == nil && setAudioPrompt(cb.audioPrompt, ask != 0) {
		return 1
	}
	return 0
}

//export pac_share_audio_permission
func pac_share_audio_permission(h C.uintptr_t, allowed C.int) {
	if grant := cgo.Handle(h).Value().(shareCallbacks).audioPermission; grant != nil {
		grant(allowed != 0)
	}
}

//export pac_share_microphone_permission
func pac_share_microphone_permission(h C.uintptr_t, allowed C.int) {
	if grant := cgo.Handle(h).Value().(shareCallbacks).microphonePermission; grant != nil {
		grant(allowed != 0)
	}
}

//export pac_share_privacy_permission
func pac_share_privacy_permission(h C.uintptr_t, allowed C.int) {
	if grant := cgo.Handle(h).Value().(shareCallbacks).privacyPermission; grant != nil {
		grant(allowed != 0)
	}
}

//export pac_share_privacy_state
func pac_share_privacy_state(h C.uintptr_t, on C.int, reason *C.char) {
	if state := cgo.Handle(h).Value().(shareCallbacks).privacyState; state != nil {
		text := ""
		if reason != nil {
			text = C.GoString(reason)
		}
		state(on != 0, text)
	}
}

//export pac_share_privacy_remember
func pac_share_privacy_remember(h C.uintptr_t, allowed C.int) C.int {
	trust := cgo.Handle(h).Value().(shareCallbacks).trust
	if trust.id == "" || setRemotePrivacy(trust.id, allowed != 0) != nil {
		return 0
	}
	return 1
}

//export pac_share_remote_escape
func pac_share_remote_escape(h C.uintptr_t) C.int {
	if remote := cgo.Handle(h).Value().(shareCallbacks).remoteEscape; remote != nil && remote() {
		return 1
	}
	return 0
}

//export pac_share_audio
func pac_share_audio(h C.uintptr_t, id C.uint64_t, data unsafe.Pointer, size C.int) {
	if audio := cgo.Handle(h).Value().(shareCallbacks).audio; audio != nil && size > 0 && size <= 4096 {
		audio(uint64(id), C.GoBytes(data, size))
	}
}

//export pac_share_stopped
func pac_share_stopped(h C.uintptr_t) {
	cgo.Handle(h).Value().(shareCallbacks).stop()
}

//export pac_share_remember
func pac_share_remember(h C.uintptr_t, control C.int) C.int {
	if cgo.Handle(h).Value().(shareCallbacks).trust.remember(control != 0) {
		return 1
	}
	return 0
}

//export pac_share_revoked
func pac_share_revoked(h C.uintptr_t) C.int {
	if cgo.Handle(h).Value().(shareCallbacks).trust.revoked() {
		return 1
	}
	return 0
}
