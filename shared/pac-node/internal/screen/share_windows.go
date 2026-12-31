package screen

import (
	"context"
	"image"
	"os"
	"path/filepath"
	"sync/atomic"
	"time"
	"unsafe"
)

// A window can briefly lose foreground activation during a click or when
// the consent dialog closes. The active input desktop and unlocked WTS
// session are the authority. The consent button still requires foreground.
func ShareGraphicSession() bool {
	return unsafe.Sizeof(uintptr(0)) == 8 && threadDPI.Find() == nil && getSystemDPI.Find() == nil && defSubclassProc.Find() == nil &&
		currentInputSource.Find() == nil && setWindowSubclass.Find() == nil &&
		desktopActive()
}

// H264Probe 说明这台设备此刻能不能用硬件编 H.264，由 pac-node 在单独的进程里跑 ProbeH264：
// 显卡驱动崩溃或卡住时，屏幕共享退回 JPEG，不受牵连。
var H264Probe func() bool

var windowsAVCAvailable = func() bool { return false }

// The optional desktop copier is used on 64-bit Windows only, after consent.
// A nil copier follows the ordinary GDI path for every frame.
type desktopCopy interface {
	blit(Display, []byte) (copied, drawPointer bool, err error)
	close()
}

var newDesktopCopy = func() desktopCopy { return nil }

// WindowsSoftwareAVC is an explicit host preference for the synchronous
// encoder. If the local probe fails, the hardware path is still available.
func WindowsSoftwareAVC() bool {
	return os.Getenv("PAC_WINDOWS_H264") == "1" && windowsAVCAvailable()
}

func ShareCodecs() []VideoCodec {
	if WindowsSoftwareAVC() || H264Probe != nil && H264Probe() {
		return []VideoCodec{CodecH264, CodecJPEG}
	}
	return []VideoCodec{CodecJPEG}
}

func notifyShareGrantRevoked(string) {}

// Windows requires the caller's live device and SSH key authorization check. Never use the
// generic backend, unattended grant store, or protocol-1 entry point here.
func runShareSession(_ context.Context, s ShareSession) error {
	s.Stop()
	return unsupported()
}

type WindowsShare struct {
	winClipboard
	authorized func() error
	bar        atomic.Pointer[winShareBar]
	displays   []Display
	expanded   atomic.Pointer[[]Display]
	input      winShareInput
	dupFrames  atomic.Uint64
}

func NewWindowsShare(authorized func() error) *WindowsShare {
	s := &WindowsShare{authorized: authorized}
	s.winClipboard.authorize = s.control
	s.input = winShareInput{allowed: s.control, send: s.send, keys: map[int]bool{}, buttons: map[string]bool{}}
	return s
}

func (s *WindowsShare) allowedDisplays() []Display {
	if expanded := s.expanded.Load(); expanded != nil {
		return *expanded
	}
	return s.displays
}

func (s *WindowsShare) allowed() error {
	if s.authorized == nil || !ShareGraphicSession() {
		return unavailableDesktop()
	}
	return s.authorized()
}

func (s *WindowsShare) active() error {
	if bar := s.bar.Load(); bar == nil || !bar.visible() {
		return ErrShareRefused
	}
	return s.allowed()
}

func (s *WindowsShare) control() error {
	if bar := s.bar.Load(); bar == nil || !bar.control.Load() {
		return ErrShareRefused
	}
	return s.active()
}

// DuplicationFrames is a diagnostic count. It never reports a GDI fallback
// as a frame obtained via Desktop Duplication.
func (s *WindowsShare) DuplicationFrames() uint64 { return s.dupFrames.Load() }

func (s *WindowsShare) RunShare(ctx context.Context, session ShareSession) error {
	var device desktopCopy
	software := WindowsSoftwareAVC()
	if software {
		device = newDesktopCopy()
		if device != nil {
			defer device.close()
		}
	}
	var audioPrompt string
	var sound *attendedSound
	defer func() { sound.revoke() }()
	stop := session.Stop
	session.Stop = func() {
		// Stop accepts only releases of keys/buttons already held. In particular,
		// cleanup must never move the pointer to a stale location.
		if bar := s.bar.Load(); bar != nil {
			bar.Update(false)
		}
		stop()
	}
	defer s.bar.Store(nil)
	backend := polledShare{
		now:      time.Now,
		attended: s.active,
		consent: func(ctx context.Context, req ShareConsentRequest) (ShareConsentResult, error) {
			if err := s.allowed(); err != nil {
				return ShareConsentResult{}, err
			}
			displays, err := Displays()
			if err != nil {
				return ShareConsentResult{}, err
			}
			s.displays = displays
			choices := soundChoices(session)
			var output string
			if choices.system || choices.microphone {
				output = defaultOutputID()
				if output == "" {
					choices = soundOptions{}
				}
			}
			if output != "" && session.Identity.SessionBinding() != "" {
				audioPrompt = filepath.Join(filepath.Dir(session.Identity.ScreenConfigPath), "screen-ask-audio-once")
			}
			if res, ok := windowsDeviceConsent(session.Identity, req, audioPrompt); ok {
				return res, nil
			}
			res, err := askWindowsShare(ctx, req, s.allowed, choices)
			if err == nil && res.Control && choices.permits(res.sound) && output != "" && defaultOutputID() == output {
				sound = newAttendedSound(ctx, session, res.sound, s.control, func() (soundEndpoint, error) {
					return openWindowsSound(res.sound, output)
				})
			}
			return res, err
		},
		indicator: func(peer string, control bool, stop func()) ShareIndicator {
			bar := newWinShareBar(ctx, peer, control, s.allowed, stop, sound, audioPrompt)
			if bar == nil {
				return nil
			}
			s.bar.Store(bar)
			sound.grant()
			return bar
		},
		configureSound: func(c StreamConfig) { sound.configure(c) },
		video: func(emit func(Frame)) (shareVideo, error) {
			v, err := openWinVideo(emit)
			if err != nil {
				return nil, err
			}
			return sharedDisplays{v, s}, nil
		},
		captureScaled: func(d Display, w, h int, showCursor bool) (image.Image, error) {
			if !includesMonitor(s.allowedDisplays(), d) {
				return nil, unavailableDesktop()
			}
			img, err := captureWindowsUsing(d, w, h, showCursor, device, &s.dupFrames)
			if err == errScaleUnsupported {
				img, err = captureWindowsFrame(d, d.PixelWidth, d.PixelHeight, showCursor)
			}
			return img, err
		},
	}
	if software {
		backend.video = nil
	}
	return backend.run(ctx, session)
}

// sharedDisplays 只让硬件通路采集机主同意时列出的显示器，和 GDI 采集一样。
type sharedDisplays struct {
	*winVideo
	share *WindowsShare
}

func (v sharedDisplays) Next(cfg StreamConfig, wait time.Duration) (bool, error) {
	if !includesMonitor(v.share.allowedDisplays(), cfg.Display) {
		return false, unavailableDesktop()
	}
	return v.winVideo.Next(cfg, wait)
}

func (s *WindowsShare) Post(e Event) error {
	return s.input.post(e)
}

func (s *WindowsShare) send(e Event, cleanup bool) error {
	leave, err := enterDesktop()
	if err != nil {
		return err
	}
	defer leave()
	var desktop Rect
	if !cleanup && e.Kind != "key_down" && e.Kind != "key_up" {
		d := winShareDisplay(s.allowedDisplays(), e)
		if d.Index == 0 || checkMonitor(d) != nil {
			if e.Kind != "mouse_up" {
				return unavailableDesktop()
			}
			cleanup = true
		}
		desktop = virtualDesktop()
	}
	in, err := win32RemoteInput(e, desktop, cleanup)
	if err != nil {
		return err
	}
	fillRemoteScanCode(&in)
	if n, _, _ := sendInput.Call(1, uintptr(unsafe.Pointer(&in)), unsafe.Sizeof(in)); n != 1 {
		return Errorf(CodeInternal, "Windows rejected the remote input")
	}
	return nil
}

var mapVirtualKey = user32.NewProc("MapVirtualKeyW")

// Keep wVk for Windows shortcut/layout handling, and populate wScan too.
// Chromium derives KeyboardEvent.code from the scan code in the key message.
// A VK-only SendInput types "a" but leaves the physical key unidentified.
func fillRemoteScanCode(in *win32Input) {
	if in.kind != 1 || in.data.y&winUnicode != 0 || in.data.x>>16 != 0 {
		return
	}
	const vkToScanEx = 4
	mapped, _, _ := mapVirtualKey.Call(uintptr(uint16(in.data.x)), vkToScanEx)
	if mapped == 0 || mapped>>8 == 0xe1 {
		return
	}
	in.data.x |= uint32(mapped&0xff) << 16
	if mapped>>8 == 0xe0 {
		in.data.y |= winExtended
	}
}
