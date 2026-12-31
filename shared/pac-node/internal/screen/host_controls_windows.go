package screen

import (
	"unsafe"

	"golang.org/x/sys/windows"
)

// mmdeviceapi.h 和 endpointvolume.h。每次在同一 COM 套间内取得和释放端点，
// 跨次只保存设备 ID 和原来的静音状态，默认输出切换后仍能恢复原来的扬声器。
var (
	createCOMObject    = ole32.NewProc("CoCreateInstance")
	clsAudioEnumerator = winGUID{0xbcde0395, 0xe52f, 0x467c, [8]byte{0x8e, 0x3d, 0xc4, 0x57, 0x92, 0x91, 0x69, 0x2e}}
	iidAudioEnumerator = winGUID{0xa95664d2, 0x9614, 0x4f35, [8]byte{0xa7, 0x46, 0xde, 0x8d, 0xb6, 0x36, 0x17, 0xe6}}
	iidEndpointVolume  = winGUID{0x5cdf2c82, 0x841e, 0x4546, [8]byte{0x97, 0x22, 0x0c, 0xf7, 0x40, 0x78, 0x22, 0x9a}}
)

const (
	vtDefaultAudioEndpoint = 4
	vtAudioDevice          = 5
	vtAudioActivate        = 3
	vtAudioDeviceID        = 5
	vtEndpointSetMute      = 14
	vtEndpointGetMute      = 15
)

type windowsMute struct{ held map[string]bool }

func NewHostMute() HostMute {
	return &windowsMute{held: make(map[string]bool)}
}

// Keep the same render endpoint identity for muting, loopback and playback.
// Never obtain a capture endpoint, even when no output device is connected.
func withOutputDevice(id string, visit func(string, *comObject) error) error {
	leave, err := enterCOM()
	if err != nil {
		return err
	}
	defer leave()
	var enumerator, device *comObject
	const inProcess = 1
	hr, _, _ := createCOMObject.Call(uintptr(unsafe.Pointer(&clsAudioEnumerator)), 0, inProcess, uintptr(unsafe.Pointer(&iidAudioEnumerator)), uintptr(unsafe.Pointer(&enumerator)))
	if err := comError("CoCreateInstance(MMDeviceEnumerator)", hr); err != nil {
		return err
	}
	defer enumerator.release()
	if id == "" {
		const render, multimedia = 0, 1
		hr = enumerator.call(vtDefaultAudioEndpoint, render, multimedia, uintptr(unsafe.Pointer(&device)))
	} else {
		p, err := windows.UTF16PtrFromString(id)
		if err != nil {
			return err
		}
		hr = enumerator.call(vtAudioDevice, uintptr(unsafe.Pointer(p)), uintptr(unsafe.Pointer(&device)))
	}
	if err := comError("IMMDeviceEnumerator", hr); err != nil {
		return err
	}
	defer device.release()
	if id == "" {
		var p *uint16
		if err := comError("IMMDevice.GetId", device.call(vtAudioDeviceID, uintptr(unsafe.Pointer(&p)))); err != nil {
			return err
		}
		id = windows.UTF16PtrToString(p)
		coTaskMemFree.Call(uintptr(unsafe.Pointer(p)))
		if id == "" {
			return Errorf(CodeUnsupported, "no Windows audio output")
		}
	}
	return visit(id, device)
}

func withOutput(id string, visit func(string, *comObject) error) error {
	return withOutputDevice(id, func(id string, device *comObject) error {
		var volume *comObject
		const inProcess = 1
		if err := comError("IMMDevice.Activate", device.call(vtAudioActivate, uintptr(unsafe.Pointer(&iidEndpointVolume)), inProcess, 0, uintptr(unsafe.Pointer(&volume)))); err != nil {
			return err
		}
		defer volume.release()
		return visit(id, volume)
	})
}

func (m *windowsMute) Hold() error {
	return withOutput("", func(id string, volume *comObject) error {
		if _, ok := m.held[id]; ok {
			return nil
		}
		var muted int32
		if err := comError("IAudioEndpointVolume.GetMute", volume.call(vtEndpointGetMute, uintptr(unsafe.Pointer(&muted)))); err != nil {
			return err
		}
		if muted == 0 {
			if err := comError("IAudioEndpointVolume.SetMute", volume.call(vtEndpointSetMute, 1, 0)); err != nil {
				return err
			}
		}
		m.held[id] = muted != 0
		return nil
	})
}

func (m *windowsMute) Restore() {
	for id, wasMuted := range m.held {
		if !wasMuted {
			_ = withOutput(id, func(_ string, volume *comObject) error {
				return comError("IAudioEndpointVolume.SetMute", volume.call(vtEndpointSetMute, 0, 0))
			})
		}
	}
	clear(m.held)
}

var lockWorkStation = user32.NewProc("LockWorkStation")

func LockAvailable() bool { return true }

// LockScreen 锁定当前登录的桌面。
func LockScreen() error {
	if ok, _, _ := lockWorkStation.Call(); ok == 0 {
		return Errorf(CodeInternal, "cannot lock this Windows device")
	}
	return nil
}
