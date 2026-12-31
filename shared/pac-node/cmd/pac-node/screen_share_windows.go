package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync/atomic"
	"syscall"
	"time"

	"golang.org/x/sys/windows"

	"github.com/wuzihuang/pac/pac-node/internal/remotescreen"
	"github.com/wuzihuang/pac/pac-node/internal/screen"
	"github.com/wuzihuang/pac/pac-node/internal/version"
)

func init() {
	windowsVideoProbes = map[string]func() error{
		"probe-h264":     screen.ProbeH264,
		"probe-hevc":     screen.ProbeHEVC,
		"probe-av1":      screen.ProbeAV1,
		"probe-h264-144": screen.ProbeH264HighFPS,
	}
	screen.H264Probe = func() bool { return cachedWindowsProbe("h264") }
	startWindowsVideoProbes = func(direct bool) (hevc, av1, highFPS func() bool) {
		// Some cards allow only two simultaneous sessions. Leave one for
		// the desktop and never wait for optional modes at the consent dialog.
		var h, a, fast atomic.Bool
		go func() {
			if screen.WindowsSoftwareAVC() {
				return
			}
			h.Store(cachedWindowsProbe("hevc"))
			a.Store(cachedWindowsProbe("av1"))
			if direct {
				fast.Store(cachedWindowsProbe("h264-144"))
			}
		}()
		if direct {
			highFPS = fast.Load
		}
		return h.Load, a.Load, highFPS
	}
	configureWindowsShare = func(sys *remotescreen.System2, authorized func() error) {
		session := screen.NewWindowsShare(authorized)
		session.AttachVirtualDisplays(sys.Virtual)
		sys.Share, sys.Post, sys.Clipboard = session.RunShare, recordWindowsInput(session.Post, sys.Record), session
		sys.Cursor, sys.PreciseScroll = session, true
		sys.SideView = nil
	}
}

const videoProbeLifetime = 10 * time.Minute

// cachedWindowsProbe 在单独的进程里真的编一帧。`screen info` 会被反复调用，结果记十分钟；
// 期间换了显卡或驱动也不要紧，共享途中编码失败会自己退回 JPEG。
func cachedWindowsProbe(codec string) bool {
	type result struct {
		Version string    `json:"version"`
		At      time.Time `json:"at"`
		OK      bool      `json:"ok"`
	}
	file, known := "", false
	if base, err := os.UserCacheDir(); err == nil {
		file = filepath.Join(base, "PAC", codec+"-probe.json")
		var last result
		if data, err := os.ReadFile(file); err == nil && json.Unmarshal(data, &last) == nil && last.Version == version.Version {
			if age := time.Since(last.At); age >= 0 && age < videoProbeLifetime {
				return last.OK
			}
			known = last.OK
		}
	}
	exe, err := os.Executable()
	if err != nil {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, "screen", "probe-"+codec)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	ok, save := settleWindowsProbe(cmd.Run() == nil, windowsShareHeld.Load() == 0 && windowsShareActive(), known)
	if !save {
		return ok
	}
	if data, err := json.Marshal(result{version.Version, time.Now(), ok}); err == nil && file != "" {
		os.MkdirAll(filepath.Dir(file), 0o700)
		os.WriteFile(file, data, 0o600)
	}
	return ok
}

const windowsShareLock = `Local\PAC.Windows.ScreenShare`

// windowsShareHeld counts the slots of this process.
var windowsShareHeld atomic.Int32

// windowsShareActive reports whether any process on this desktop holds the sharing slot.
func windowsShareActive() bool {
	name, err := windows.UTF16PtrFromString(windowsShareLock)
	if err != nil {
		return false
	}
	mutex, err := windows.OpenMutex(windows.SYNCHRONIZE, false, name)
	if err != nil {
		return false
	}
	windows.CloseHandle(mutex)
	return true
}

var errShareBusy = screen.Errorf(screen.CodeShareBusy, "这台 Windows 设备已经有屏幕共享请求或会话。")

const (
	// The old session may spend about 5 seconds on its folder, sound, displays and last message.
	// Giving up sooner would leave nobody connected.
	shareTakeoverTimeout = 10 * time.Second
	shareTakeoverPoll    = 25 * time.Millisecond
)

type shareSlot struct {
	context.Context
	cancel        context.CancelCauseFunc
	mutex         windows.Handle
	takeoverEvent windows.Handle
	stopEvent     windows.Handle
	done          chan struct{}
	release       func()
}

// One prompt or session per interactive desktop, including view-only requests.
// Block Agent input too, so an overlapping command cannot operate the prompt.
func claimShareSlot(parent context.Context, _ bool) (*shareSlot, error) {
	if !screen.ShareGraphicSession() {
		return nil, errors.New("请先解锁 Windows 设备，并在已登录的桌面中运行 PAC。")
	}
	return reserveWindowsShare(parent, windowsShareLock, os.Getenv(envScreenFile))
}

func claimShareSlotTakeover(parent context.Context) (*shareSlot, error) {
	if !screen.ShareGraphicSession() {
		return nil, errors.New("请先解锁 Windows 设备，并在已登录的桌面中运行 PAC。")
	}
	return reserveWindowsShareTakeover(parent, windowsShareLock, os.Getenv(envScreenFile))
}

func reserveWindowsShare(parent context.Context, lockName, config string) (*shareSlot, error) {
	name, err := windows.UTF16PtrFromString(lockName)
	if err != nil {
		return nil, err
	}
	mutex, err := windows.CreateMutex(nil, false, name)
	if err != nil {
		if mutex != 0 {
			windows.CloseHandle(mutex)
		}
		if errors.Is(err, windows.ERROR_ALREADY_EXISTS) {
			return nil, errShareBusy
		}
		return nil, err
	}
	release, err := claimAgentScreen(config + ".agent.lock")
	if err != nil {
		windows.CloseHandle(mutex)
		return nil, err
	}
	takeoverName, err := windows.UTF16PtrFromString(lockName + ".Takeover")
	if err != nil {
		release()
		windows.CloseHandle(mutex)
		return nil, err
	}
	takeoverEvent, err := windows.CreateEvent(nil, 1, 0, takeoverName)
	if err != nil && !errors.Is(err, windows.ERROR_ALREADY_EXISTS) {
		release()
		windows.CloseHandle(mutex)
		return nil, err
	}
	_ = windows.ResetEvent(takeoverEvent)
	stopEvent, err := windows.CreateEvent(nil, 1, 0, nil)
	if err != nil {
		windows.CloseHandle(takeoverEvent)
		release()
		windows.CloseHandle(mutex)
		return nil, err
	}
	ctx, cancel := context.WithCancelCause(parent)
	done := make(chan struct{})
	go func() {
		defer close(done)
		handles := []windows.Handle{takeoverEvent, stopEvent}
		wait, werr := windows.WaitForMultipleObjects(handles, false, windows.INFINITE)
		if werr == nil && wait == windows.WAIT_OBJECT_0 {
			cancel(screen.ErrShareReplaced)
		}
	}()
	windowsShareHeld.Add(1)
	return &shareSlot{
		Context:       ctx,
		cancel:        cancel,
		mutex:         mutex,
		takeoverEvent: takeoverEvent,
		stopEvent:     stopEvent,
		done:          done,
		release:       release,
	}, nil
}

func signalWindowsShareTakeover(lockName string) {
	takeoverName, err := windows.UTF16PtrFromString(lockName + ".Takeover")
	if err != nil {
		return
	}
	ev, err := windows.OpenEvent(windows.EVENT_MODIFY_STATE, false, takeoverName)
	if err != nil {
		return
	}
	_ = windows.SetEvent(ev)
	windows.CloseHandle(ev)
}

func reserveWindowsShareTakeover(parent context.Context, lockName, config string) (result *shareSlot, resultErr error) {
	deadline := time.Now().Add(shareTakeoverTimeout)
	preemptName, err := windows.UTF16PtrFromString(lockName + ".Preempt")
	if err != nil {
		return nil, err
	}
	preempt, err := windows.CreateMutex(nil, false, preemptName)
	if err != nil && !errors.Is(err, windows.ERROR_ALREADY_EXISTS) {
		return nil, err
	}
	defer windows.CloseHandle(preempt)
	// Windows mutex ownership follows the OS thread, including across timer waits.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	acquired := false
	for !acquired {
		wait, werr := windows.WaitForSingleObject(preempt, uint32(shareTakeoverPoll/time.Millisecond))
		if werr != nil {
			return nil, werr
		}
		if wait == windows.WAIT_OBJECT_0 || wait == windows.WAIT_ABANDONED {
			acquired = true
			break
		}
		if time.Now().After(deadline) {
			return nil, errShareBusy
		}
		if parent.Err() != nil {
			return nil, parent.Err()
		}
	}
	defer func() {
		if err := windows.ReleaseMutex(preempt); err != nil {
			if result != nil {
				result.close()
				result = nil
			}
			resultErr = errors.Join(resultErr, err)
		}
	}()
	// Waiting behind another takeover must not use up the old session's time to end.
	deadline = time.Now().Add(shareTakeoverTimeout)
	for {
		slot, err := reserveWindowsShare(parent, lockName, config)
		if err == nil {
			return slot, nil
		}
		if !errors.Is(err, errShareBusy) {
			return nil, err
		}
		signalWindowsShareTakeover(lockName)
		remaining := time.Until(deadline)
		if remaining <= 0 {
			return nil, errShareBusy
		}
		timer := time.NewTimer(min(shareTakeoverPoll, remaining))
		select {
		case <-parent.Done():
			timer.Stop()
			return nil, parent.Err()
		case <-timer.C:
		}
	}
}

func (s *shareSlot) close() {
	s.cancel(nil)
	if s.stopEvent != 0 {
		_ = windows.SetEvent(s.stopEvent)
	}
	if s.done != nil {
		<-s.done
	}
	s.release()
	if s.stopEvent != 0 {
		windows.CloseHandle(s.stopEvent)
	}
	if s.takeoverEvent != 0 {
		windows.CloseHandle(s.takeoverEvent)
	}
	windows.CloseHandle(s.mutex)
	windowsShareHeld.Add(-1)
}

func (*shareSlot) bind(string) error   { return nil }
func (*shareSlot) primaryHolder() bool { return true }
func (*shareSlot) publish(string) bool { return false }
