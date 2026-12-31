package screen

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	setWindowPos       = user32.NewProc("SetWindowPos")
	showSoundButton    = user32.NewProc("ShowWindow")
	getWindowLong      = user32.NewProc("GetWindowLongW")
	setWindowText      = user32.NewProc("SetWindowTextW")
	redrawWindow       = user32.NewProc("RedrawWindow")
	isWindowEnabled    = user32.NewProc("IsWindowEnabled")
	windowFromPoint    = user32.NewProc("WindowFromPoint")
	currentInputSource = user32.NewProc("GetCurrentInputMessageSource")
	getClientRect      = user32.NewProc("GetClientRect")
	peekMessage        = user32.NewProc("PeekMessageW")
	dispatchMessage    = user32.NewProc("DispatchMessageW")
	sendMessage        = user32.NewProc("SendMessageW")
	getSystemDPI       = user32.NewProc("GetDpiForSystem")
	createFont         = gdi32.NewProc("CreateFontW")
	commonControls     = windows.NewLazySystemDLL("comctl32.dll")
	setWindowSubclass  = commonControls.NewProc("SetWindowSubclass")
	defSubclassProc    = commonControls.NewProc("DefSubclassProc")
	shareButtons       sync.Map // HWND -> *shareButton, only accessed on the window's owning thread
)

type shareChoice int

const (
	noChoice shareChoice = iota
	denyShare
	allowView
	allowControl
	toggleSystemSound
	toggleControllerMic
	revokeSound
	toggleNextPrompt
)

type winSharePanel struct {
	window, label, font                                  uintptr
	buttons                                              []uintptr
	choice                                               shareChoice
	systemSound, controllerMic, soundLabel, revokeButton uintptr
	promptButton                                         uintptr
	selected                                             soundMode
	revoked                                              bool
}

type shareButton struct {
	panel  *winSharePanel
	choice shareChoice
	down   bool
}

// Do not accept WM_COMMAND/BM_CLICK or SendInput as consent. Only a physical
// press and release on the same foreground button can authorize this session.
var shareButtonProc = windows.NewCallback(func(hwnd, msg, w, l, _, _ uintptr) uintptr {
	if raw, ok := shareButtons.Load(hwnd); ok && (msg == 0x201 || msg == 0x202) { // WM_LBUTTONDOWN / UP
		button := raw.(*shareButton)
		var source struct{ device, origin uint32 }
		ok, _, _ := currentInputSource.Call(uintptr(unsafe.Pointer(&source)))
		physical := ok != 0 && source.origin == 1 && source.device != 0
		if msg == 0x201 {
			button.down = physical
			if button.choice == denyShare || button.choice == revokeSound {
				// Revocation is always safe. Only a physical release may grant.
				button.panel.choice = button.choice
			}
		} else {
			var bounds windows.Rect
			x, y := int32(int16(l)), int32(int16(l>>16))
			valid, _, _ := getClientRect.Call(hwnd, uintptr(unsafe.Pointer(&bounds)))
			if button.down && physical && valid != 0 && x >= 0 && y >= 0 && x < bounds.Right && y < bounds.Bottom &&
				button.panel.choice == noChoice && buttonVisible(hwnd) &&
				(button.choice == toggleNextPrompt || windows.GetForegroundWindow() == windows.HWND(button.panel.window)) {
				button.panel.choice = button.choice
			}
			button.down = false
		}
	}
	result, _, _ := defSubclassProc.Call(hwnd, msg, w, l)
	return result
})

func buttonVisible(button uintptr) bool {
	if !windows.IsWindowVisible(windows.HWND(button)) {
		return false
	}
	if ok, _, _ := isWindowEnabled.Call(button); ok == 0 {
		return false
	}
	var rect windows.Rect
	if ok, _, _ := getWindowRect.Call(button, uintptr(unsafe.Pointer(&rect))); ok == 0 || rect.Right <= rect.Left || rect.Bottom <= rect.Top {
		return false
	}
	// WindowFromPoint takes POINT by value on 64-bit Windows. The center of
	// the button must be reachable, even if another topmost window appeared.
	x, y := uint32((rect.Left+rect.Right)/2), uint32((rect.Top+rect.Bottom)/2)
	hit, _, _ := windowFromPoint.Call(uintptr(uint64(x) | uint64(y)<<32))
	return hit == button
}

var shareWindowsLabels = sync.OnceValue(func() map[string]string {
	preferred, _ := windows.GetUserPreferredUILanguages(windows.MUI_LANGUAGE_NAME)
	var labels map[string]string
	_ = json.Unmarshal(shareMessages(preferred), &labels)
	return labels
})

func shareText(source string) string {
	if label := shareWindowsLabels()[source]; label != "" {
		return label
	}
	return source
}

func sharePeer(peer string) string {
	name := strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || strings.ContainsRune("._- ", r) {
			return r
		}
		return -1
	}, peer)
	if strings.TrimSpace(name) == "" {
		return shareText("已配对的云电脑")
	}
	runes := []rune(name)
	if len(runes) > 17 {
		return string(runes[:16]) + "…"
	}
	return name
}

func panelText(peer string, control bool) string {
	if control {
		return "PAC · " + shareText("正在控制") + " · " + sharePeer(peer)
	}
	return "PAC · " + shareText("正在查看") + " · " + sharePeer(peer)
}

func (p *winSharePanel) close() {
	for _, button := range p.buttons {
		shareButtons.Delete(button)
	}
	if p.window != 0 {
		destroyWindow.Call(p.window)
	}
	if p.font != 0 {
		deleteObject.Call(p.font)
	}
}

func (p *winSharePanel) visible() bool {
	style, _, _ := getWindowLong.Call(p.window, ^uintptr(19)) // GWL_EXSTYLE
	if style&0x8 == 0 {
		return false
	} // WS_EX_TOPMOST
	if !visibleWindow(windows.HWND(p.window)) || !windows.IsWindowVisible(windows.HWND(p.label)) {
		return false
	}
	if p.soundLabel != 0 && !windows.IsWindowVisible(windows.HWND(p.soundLabel)) {
		return false
	}
	for _, button := range p.buttons {
		if p.revoked && button == p.revokeButton {
			continue
		}
		if !buttonVisible(button) {
			return false
		}
	}
	return len(p.buttons) > 0
}

func (p *winSharePanel) poll() shareChoice {
	var msg struct {
		window              uintptr
		message             uint32
		w, l                uintptr
		time, x, y, private uint32
	}
	// Bound each batch so even a continuous queue cannot starve cancellation.
	for range 64 {
		ok, _, _ := peekMessage.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0, 1)
		if ok == 0 {
			break
		}
		if msg.message == 0x12 || msg.message == 0x10 || msg.message == 0x100 && msg.w == 0x1b {
			return denyShare
		}
		dispatchMessage.Call(uintptr(unsafe.Pointer(&msg)))
		if p.choice != noChoice {
			break
		}
	}
	return p.choice
}

// Both panels use native child controls on the same locked desktop thread.
// No console command, script interpreter, unattended timeout or default approval.
func openWinSharePanel(peer string, control, prompt bool, choices soundOptions, mode soundMode, nextPrompt bool) (*winSharePanel, error) {
	dpi, _, _ := getSystemDPI.Call()
	if dpi == 0 {
		return nil, unavailableDesktop()
	}
	px := func(n int) int { return (n*int(dpi) + 48) / 96 }
	w, h, stopWidth := 480, 56, 110
	denyWidth, viewWidth, controlWidth := 88, 116, 134
	localized := len(shareWindowsLabels()) != 0
	if localized {
		w, stopWidth = 600, 188
		denyWidth, viewWidth, controlWidth = 112, 182, 234
	}
	promptHeight := 180
	if localized {
		promptHeight = 256
	}
	if prompt {
		h = promptHeight
		if choices.system {
			h += 34
		}
		if choices.microphone {
			h += 34
		}
	} else if mode != soundOff {
		h += 40
	}
	screenWidth, _, _ := getSystemMetrics.Call(0)
	// A paired session without sound stays on one row. Keep the stop
	// button at the right edge even on a small or high-DPI display.
	promptWidth := 0
	if nextPrompt && !prompt && mode == soundOff {
		promptWidth = 232
		if localized {
			promptWidth = 320
		}
		w = min(w+promptWidth+8, int(screenWidth)*96/int(dpi))
		promptWidth = min(promptWidth, w-stopWidth-202)
		if promptWidth < 120 {
			return nil, unavailableDesktop()
		}
	}
	screenHeight, _, _ := getSystemMetrics.Call(1)
	x, y := (int(screenWidth)-px(w))/2, px(12)
	if prompt {
		y = (int(screenHeight) - px(h)) / 2
	}
	if x < 0 || y < 0 || y+px(h) > int(screenHeight) {
		return nil, unavailableDesktop()
	}
	p := &winSharePanel{}
	fail := func() (*winSharePanel, error) { p.close(); return nil, unavailableDesktop() }
	create := func(class, text string, ex, style uintptr, left, top, width, height int, parent uintptr) uintptr {
		cls, _ := windows.UTF16PtrFromString(class)
		label, _ := windows.UTF16PtrFromString(text)
		hwnd, _, _ := createWindow.Call(ex, uintptr(unsafe.Pointer(cls)), uintptr(unsafe.Pointer(label)), style,
			uintptr(px(left)), uintptr(px(top)), uintptr(px(width)), uintptr(px(height)), parent, 0, 0, 0)
		if hwnd != 0 && p.font != 0 {
			sendMessage.Call(hwnd, 0x30, p.font, 1)
		} // WM_SETFONT
		return hwnd
	}
	const (
		toolTopmost = 0x80 | 0x8
		noActivate  = 0x08000000
		popup       = 0x80000000 | 0x00800000 | 0x02000000 | 0x100 // popup, border, clip children, SS_NOTIFY
		child       = 0x40000000 | 0x10000000
	)
	ex, flags := uintptr(toolTopmost), uintptr(0x40) // SWP_SHOWWINDOW
	if !prompt {
		ex |= noActivate
		flags |= 0x10
	}
	p.window = create("STATIC", "", ex, popup, 0, 0, w, h, 0)
	if p.window == 0 {
		return fail()
	}
	face, _ := windows.UTF16PtrFromString("Microsoft YaHei UI")
	p.font, _, _ = createFont.Call(uintptr(-px(15)), 0, 0, 0, 400, 0, 0, 0, 1, 0, 0, 5, 0, uintptr(unsafe.Pointer(face)))
	if p.font == 0 {
		return fail()
	}
	button := func(text string, choice shareChoice, left, top, width int) bool {
		style := uintptr(child)
		// BS_CHECKBOX, not auto-check. Only the physical click handler below
		// updates the stored choice. BM_CLICK and WM_COMMAND never grant it.
		if choice == toggleSystemSound || choice == toggleControllerMic {
			style |= 2
		}
		height := 34
		if choice == toggleNextPrompt {
			style |= 0x2000 // BS_MULTILINE
			top, height = 5, 44
		}
		hwnd := create("BUTTON", text, 0, style, left, top, width, height, p.window)
		if hwnd == 0 {
			return false
		}
		p.buttons = append(p.buttons, hwnd)
		switch choice {
		case toggleSystemSound:
			p.systemSound = hwnd
		case toggleControllerMic:
			p.controllerMic = hwnd
		case revokeSound:
			p.revokeButton = hwnd
		case toggleNextPrompt:
			p.promptButton = hwnd
		}
		shareButtons.Store(hwnd, &shareButton{panel: p, choice: choice})
		ok, _, _ := setWindowSubclass.Call(hwnd, shareButtonProc, 1, 0)
		return ok != 0
	}
	if prompt {
		body := "PAC  ·  " + sharePeer(peer) + "  ·  " + shareText("请求查看屏幕") +
			"\r\n\r\n" + shareText("对方可以切换并查看这台电脑的各个显示器。")
		if control {
			body += "\r\n" + shareText("允许控制还将开放键鼠及文字、图片和文件剪贴板。")
		}
		body += "\r\n" + shareText("本次授权在断开后失效。")
		if choices.system || choices.microphone {
			body += " " + shareText("声音仅限本次控制，可选一项。")
		}
		p.label = create("STATIC", body, 0, child|0x80, 20, 12, w-40, promptHeight-72, p.window)
		y := promptHeight - 60
		if choices.system {
			if !button(shareText("仅此次允许共享系统声音（不含麦克风）"), toggleSystemSound, 20, y, w-40) {
				return fail()
			}
			y += 34
		}
		if choices.microphone {
			if !button(shareText("允许在本机默认输出设备上播放对方的麦克风"), toggleControllerMic, 20, y, w-40) {
				return fail()
			}
		}
		controlLeft := w - 20 - controlWidth
		if !button(shareText("拒绝"), denyShare, 20, h-50, denyWidth) ||
			!button(shareText("仅允许查看"), allowView, controlLeft-8-viewWidth, h-50, viewWidth) ||
			(control && !button(shareText("允许查看和控制"), allowControl, controlLeft, h-50, controlWidth)) {
			return fail()
		}
	} else {
		labelWidth := w - 30 - stopWidth
		if promptWidth > 0 {
			labelWidth -= promptWidth + 8
		}
		p.label = create("STATIC", panelText(peer, control), 0, child|0x80|0x200|0x4000, 12, 10, labelWidth, 34, p.window)
		if !button(shareText("停止共享"), denyShare, w-14-stopWidth, 10, stopWidth) {
			return fail()
		}
		if mode != soundOff {
			p.soundLabel = create("STATIC", soundStatus(mode, false), 0, child|0x80|0x200, 12, 50, w-30-stopWidth, 34, p.window)
			if p.soundLabel == 0 || !button(shareText("撤销声音"), revokeSound, w-14-stopWidth, 50, stopWidth) {
				return fail()
			}
		} else if promptWidth > 0 && !button(shareText("下次控制连接询问声音与麦克风"), toggleNextPrompt, 20+labelWidth, 10, promptWidth) {
			return fail()
		}
	}
	if p.label == 0 {
		return fail()
	}
	if ok, _, _ := setWindowPos.Call(p.window, ^uintptr(0), uintptr(x), uintptr(y), uintptr(px(w)), uintptr(px(h)), flags); ok == 0 {
		return fail()
	}
	// Paint the full panel and its buttons synchronously before accepting
	// consent or permitting capture of the first frame.
	const paintNow = 0x1 | 0x4 | 0x80 | 0x100 // INVALIDATE | ERASE | ALLCHILDREN | UPDATENOW
	if ok, _, _ := redrawWindow.Call(p.window, 0, 0, paintNow); ok == 0 || !p.visible() {
		return fail()
	}
	return p, nil
}

func (p *winSharePanel) applySoundChoice(choice shareChoice) bool {
	if choice == toggleSystemSound && p.systemSound != 0 {
		p.selected = toggleSound(p.selected, soundSystem)
	} else if choice == toggleControllerMic && p.controllerMic != 0 {
		p.selected = toggleSound(p.selected, soundMicrophone)
	} else {
		return false
	}
	p.choice = noChoice
	for mode, button := range map[soundMode]uintptr{soundSystem: p.systemSound, soundMicrophone: p.controllerMic} {
		if button == 0 {
			continue
		}
		var checked uintptr
		if mode == p.selected {
			checked = 1
		}
		sendMessage.Call(button, 0x00f1, checked, 0) // BM_SETCHECK
	}
	return p.soundSelectionVisible()
}

func (p *winSharePanel) soundSelectionVisible() bool {
	for mode, button := range map[soundMode]uintptr{soundSystem: p.systemSound, soundMicrophone: p.controllerMic} {
		if button == 0 {
			continue
		}
		checked, _, _ := sendMessage.Call(button, 0x00f0, 0, 0) // BM_GETCHECK
		if checked > 1 || (checked == 1) != (mode == p.selected) {
			return false
		}
	}
	return true
}

func askWindowsShare(ctx context.Context, req ShareConsentRequest, allowed func() error, choices soundOptions) (ShareConsentResult, error) {
	leave, err := enterDesktop()
	if err != nil {
		return ShareConsentResult{}, err
	}
	defer leave()
	panel, err := openWinSharePanel(req.Peer, req.OffersControl, true, choices, soundOff, false)
	if err != nil {
		return ShareConsentResult{}, err
	}
	defer panel.close()
	deadline := time.NewTimer(60 * time.Second)
	defer deadline.Stop()
	ticker := time.NewTicker(20 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return ShareConsentResult{}, ctx.Err()
		case <-deadline.C:
			return ShareConsentResult{}, ErrShareRefused
		case <-ticker.C:
			choice := panel.poll()
			if !panel.visible() || choice == denyShare {
				return ShareConsentResult{}, ErrShareRefused
			}
			if err := allowed(); err != nil {
				return ShareConsentResult{}, err
			}
			if choice == toggleSystemSound || choice == toggleControllerMic {
				if !panel.applySoundChoice(choice) {
					return ShareConsentResult{}, ErrShareRefused
				}
				continue
			}
			if choice == allowView {
				return ShareConsentResult{}, nil
			}
			if choice == allowControl && req.OffersControl {
				if !panel.soundSelectionVisible() {
					return ShareConsentResult{}, ErrShareRefused
				}
				return ShareConsentResult{Control: true, sound: panel.selected}, nil
			}
		}
	}
}

type winShareBar struct {
	sound          *attendedSound
	control        atomic.Bool
	checked        atomic.Int64
	window, button uintptr // immutable once ready
	quit, done     chan struct{}
}

func (bar *winShareBar) visible() bool {
	age := time.Now().UnixMilli() - bar.checked.Load()
	if age < 0 || age >= 250 || !visibleWindow(windows.HWND(bar.window)) || !windows.IsWindowVisible(windows.HWND(bar.button)) {
		return false
	}
	enabled, _, _ := isWindowEnabled.Call(bar.button)
	return enabled != 0
}

func (bar *winShareBar) Update(control bool) {
	if !control {
		bar.control.Store(false)
		bar.sound.revoke()
	}
}

func (bar *winShareBar) Close() {
	close(bar.quit)
	<-bar.done
}

func soundStatus(mode soundMode, active bool) string {
	if mode == soundMicrophone {
		if active {
			return shareText("正在本机播放对方麦克风")
		}
		return shareText("已允许对方在本机播放麦克风")
	}
	if active {
		return shareText("正在共享本机系统声音")
	}
	return shareText("已允许对方收听系统声音")
}

func (p *winSharePanel) updateSound(text string, revoked bool) bool {
	label, _ := windows.UTF16PtrFromString(text)
	if ok, _, _ := setWindowText.Call(p.soundLabel, uintptr(unsafe.Pointer(label))); ok == 0 {
		return false
	}
	if revoked {
		p.revoked = true
		showSoundButton.Call(p.revokeButton, 0)
	}
	return true
}

func newWinShareBar(ctx context.Context, peer string, control bool, allowed func() error, stop func(), sound *attendedSound, audioPrompt string) *winShareBar {
	bar := &winShareBar{quit: make(chan struct{}), done: make(chan struct{}), sound: sound}
	bar.control.Store(control)
	ready := make(chan struct{})
	go func() {
		defer close(bar.done)
		leave, err := enterDesktop()
		if err != nil {
			return
		}
		defer leave()
		mode := soundOff
		if sound != nil {
			mode = sound.mode
		}
		panel, err := openWinSharePanel(peer, control, false, soundOptions{}, mode, control && audioPrompt != "")
		if err != nil {
			return
		}
		defer panel.close()
		defer stop()
		defer bar.checked.Store(0)
		bar.window, bar.button = panel.window, panel.buttons[0]
		bar.checked.Store(time.Now().UnixMilli())
		close(ready)
		ticker := time.NewTicker(20 * time.Millisecond)
		defer ticker.Stop()
		var playing, askNext bool
		for {
			select {
			case <-ctx.Done():
				return
			case <-bar.quit:
				return
			case <-ticker.C:
				choice := panel.poll()
				if choice == denyShare || !panel.visible() || allowed() != nil {
					return
				}
				// The no-activate bar accepts a physical click to request a
				// future dialog. It can never grant either sound permission.
				if choice == toggleNextPrompt && panel.promptButton != 0 {
					panel.choice = noChoice
					if setAudioPrompt(audioPrompt, !askNext) {
						askNext = !askNext
						title := "下次控制连接询问声音与麦克风"
						if askNext {
							title = "取消下次控制连接的权限询问"
						}
						label, _ := windows.UTF16PtrFromString(shareText(title))
						setWindowText.Call(panel.promptButton, uintptr(unsafe.Pointer(label)))
					}
				}
				if sound != nil && !panel.revoked {
					if choice == revokeSound {
						panel.choice = noChoice
						sound.revoke()
					}
					active := sound.id.Load() != 0
					if sound.ctx.Err() != nil {
						if !panel.updateSound(shareText("已撤销声音授权"), true) {
							return
						}
					} else if active != playing {
						playing = active
						if !panel.updateSound(soundStatus(mode, active), false) {
							return
						}
					}
				}
				if control && !bar.control.Load() {
					control = false
					label, _ := windows.UTF16PtrFromString(panelText(peer, false))
					if ok, _, _ := setWindowText.Call(panel.label, uintptr(unsafe.Pointer(label))); ok == 0 {
						return
					}
				}
				bar.checked.Store(time.Now().UnixMilli())
			}
		}
	}()
	select {
	case <-bar.done:
		return nil
	case <-ready:
		return bar
	}
}
