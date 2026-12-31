package remotescreen

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image/png"
	"math"
	"sync/atomic"
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/screen"
	"github.com/wuzihuang/pac/pac-node/internal/screen/wire"
)

// 控制端能对被控设备做的事：静音、结束后锁屏、加虚拟屏，以及图片剪贴板。都只在控制模式下提供，
// 从控制降到查看时一并收回。

const (
	muteInterval = time.Second
	// imageAckTimeout 内没有收到确认就放弃这张图片，不影响会话。
	imageAckTimeout = 10 * time.Second
	// maxImagePixels 拦住很小但解开后极大的图片。
	maxImagePixels = 100_000_000
	// displaySwitchWait 是删掉正在看的虚拟屏之前，等画面切走的最长时间。
	displaySwitchWait = 1500 * time.Millisecond
)

type hostControls struct {
	// 以下在 session2.mu 下读写。
	muted     bool
	lockOnEnd bool
	images    bool
	virtual   map[uint32]bool
	busy      bool // 正在加或删虚拟屏
	dropping  bool // 已撤销控制，正在释放虚拟屏
	muteStop  chan struct{}
	muteDone  chan struct{}

	stoppedHere atomic.Bool // 本机用户停止了共享
	// 在 session2.mu 下。inheritedLock：被接管的会话要求结束后锁屏；只能查看时也照样执行。
	inheritedLock bool
	started       bool // 共享真正开始过

	imageOut  chan []byte
	imageAck  chan byte
	imageID   byte          // 在 clipMu 下
	imageStop chan struct{} // 在 clipMu 下；关掉就放弃正在发的图片

	// 只有读输入的协程用。
	inID   byte
	inOpen bool
	in     bytes.Buffer
}

func newHostControls() hostControls {
	return hostControls{
		virtual:  map[uint32]bool{},
		imageOut: make(chan []byte, 1), imageAck: make(chan byte, 4*wire.ImageWindow),
	}
}

// localStop 由平台调用。会话还没因为别的原因结束，就是本机停止的：这时不锁屏，用户正在用这台设备。
func (s *session2) localStop() {
	if s.ctx.Err() == nil {
		s.host.stoppedHere.Store(true)
	}
	s.stop()
}

func (s *session2) imageClipboard() screen.ImageClipboard {
	c, _ := s.sys.Clipboard.(screen.ImageClipboard)
	return c
}

// virtualAllowed：单窗口共享没有显示器可加。
func (s *session2) virtualAllowed() bool {
	return s.canControl && s.sys.Virtual != nil && s.opts.Window == 0
}

func (s *session2) offerHost(ready map[string]any) {
	s.privacy.allowed = s.privacy.allowed && s.canControl
	if !s.canControl {
		return
	}
	if s.privacy.allowed {
		ready["privacy"] = true
	}
	if s.sys.Mute != nil {
		ready["muteHost"] = true
	}
	if s.sys.Lock != nil {
		ready["lockOnEnd"] = true
	}
	if s.imageClipboard() != nil {
		ready["clipboardImage"] = true
	}
	if s.driveAllowed() {
		ready["drive"] = true
	}
	if s.openFiles() {
		ready["clipboardFiles"] = s.files.dir
		ready["clipboardFolders"] = true
	}
	if s.virtualAllowed() {
		ready["virtualDisplay"] = true
	}
}

// applyHost 在 mu 下执行。没有提供的能力直接忽略：控制端可能刚被降为查看。
func (s *session2) applyHost(m control2) []string {
	var changes []string
	if s.downgraded || !s.canControl {
		s.setMute(false)
		s.host.lockOnEnd = false
		s.releaseVirtualIfNeeded()
		s.host.images = false
		s.files.on = false
		s.files.revoke()
		if s.drive != nil {
			s.drive.cancel()
		}
		if s.privacy.allowed {
			s.privacy = privacyState{}
			s.sendPrivacy("")
		}
		return nil
	}
	if !s.active {
		return nil
	}
	if m.ClipboardImage != nil && s.imageClipboard() != nil {
		s.host.images = *m.ClipboardImage
	}
	if m.ClipboardFiles != nil && s.files.dir != "" {
		s.files.on = *m.ClipboardFiles
		if !s.files.on {
			s.files.revoke()
		}
	}
	if m.ClipboardFolders != nil && s.files.dir != "" {
		s.files.folders = *m.ClipboardFolders
		if !s.files.folders {
			s.files.revoke()
		}
	}
	if m.Privacy != nil && s.privacy.allowed && *m.Privacy != s.privacy.wanted {
		s.privacy.wanted = *m.Privacy
		changes = append(changes, fmt.Sprintf("privacy screen %t", *m.Privacy))
	}
	report := false
	if m.MuteHost != nil && s.sys.Mute != nil {
		s.setMute(*m.MuteHost)
		changes = append(changes, fmt.Sprintf("mute this device %t", *m.MuteHost))
		report = true
	}
	if m.LockOnEnd != nil && s.sys.Lock != nil {
		s.host.lockOnEnd = *m.LockOnEnd
		if !*m.LockOnEnd {
			s.host.inheritedLock = false
		}
		changes = append(changes, fmt.Sprintf("lock at the end %t", *m.LockOnEnd))
		report = true
	}
	if report {
		s.sendHostState("")
	}
	return changes
}

func (s *session2) sendHostState(reason string) {
	msg := map[string]any{"type": "host_state", "muted": s.host.muted, "lockOnEnd": s.host.lockOnEnd || s.host.inheritedLock}
	if reason != "" {
		msg["reason"] = reason
	}
	s.send(msg)
}

// setMute 在 mu 下执行；真正的静音在自己的协程里，音频服务卡住时不拖住会话。
func (s *session2) setMute(on bool) {
	if on == s.host.muted {
		return
	}
	s.host.muted = on
	if !on {
		close(s.host.muteStop)
		return
	}
	previous := s.host.muteDone
	stop, done := make(chan struct{}), make(chan struct{})
	s.host.muteStop, s.host.muteDone = stop, done
	go func() {
		defer close(done)
		if previous != nil {
			<-previous
		}
		defer s.sys.Mute.Restore()
		ticker := time.NewTicker(muteInterval)
		defer ticker.Stop()
		first := true
		for {
			err := s.sys.Mute.Hold()
			if err != nil && first {
				s.mu.Lock()
				if s.host.muteStop == stop && s.host.muted {
					s.host.muted = false
					s.sendHostState("mute_failed")
				}
				s.mu.Unlock()
				return
			}
			first = false
			select {
			case <-stop:
				return
			case <-ticker.C:
			}
		}
	}()
}

// finishHost 在平台停下采集之后执行：恢复声音，删虚拟屏，需要时锁屏。
func (s *session2) finishHost() {
	s.mu.Lock()
	replaced := errors.Is(context.Cause(s.ctx), screen.ErrShareReplaced)
	stoppedHere := s.host.stoppedHere.Load()
	lock := s.host.lockOnEnd && s.canControl && !stoppedHere
	// 还没开始就失败时，平台也会报告停止，那不是本机用户的操作。
	lock = lock || s.host.inheritedLock && (!stoppedHere || !s.host.started)
	s.setMute(false)
	muted := s.host.muteDone
	drive := s.drive
	if drive != nil {
		drive.cancel()
	}
	s.mu.Unlock()
	if drive != nil {
		select {
		case <-drive.done:
		case <-time.After(3 * time.Second):
		}
	}
	if lock && replaced && s.sys.HandOffLock != nil && s.sys.HandOffLock() == nil {
		s.sys.Record("lock at the end passed to the next session")
		lock = false
	}
	if lock && s.sys.Lock != nil {
		if err := s.sys.Lock(); err != nil {
			s.sys.Record("lock at the end failed")
		} else {
			s.sys.Record("locked at the end")
		}
	}
	if s.sys.Virtual != nil {
		s.sys.Virtual.Close()
	}
	if muted != nil {
		select {
		case <-muted:
		case <-time.After(time.Second):
		}
	}
}

func wholeBetween(v *float64, low, high float64) (int, bool) {
	if v == nil || *v != math.Trunc(*v) || *v < low || *v > high {
		return 0, false
	}
	return int(*v), true
}

func (s *session2) changeVirtualDisplay(m control2) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.active || !s.virtualAllowed() {
		return nil
	}
	// 隐私屏只盖得住一块屏，多出一块就会结束共享。
	if s.host.busy || (m.Action == "add" && (s.privacy.wanted || s.privacy.on)) {
		s.sendDisplays(0, "busy")
		return nil
	}
	switch m.Action {
	case "add":
		// 默认跟随主显示器。
		main := s.displays[0]
		for _, d := range s.displays {
			if d.Main {
				main = d
			}
		}
		width, height := pixelSize(main)
		scale := main.Scale
		if m.Width != nil || m.Height != nil {
			w, okW := wholeBetween(m.Width, 640, 3840)
			h, okH := wholeBetween(m.Height, 480, 2160)
			if !okW || !okH {
				return errors.New("invalid virtual display size")
			}
			width, height, scale = w, h, 1
		}
		if len(s.host.virtual) >= screen.MaxVirtualDisplays || len(s.displays) >= screen.MaxTotalDisplays {
			s.sendDisplays(0, "limit")
			return nil
		}
		s.host.busy = true
		go s.addVirtual(width, height, scale)
	case "remove":
		n, ok := wholeBetween(m.Display, 1, 64)
		if !ok {
			return errors.New("invalid virtual display")
		}
		d, err := screen.PickDisplay(s.displays, n)
		if err != nil || !s.host.virtual[d.ID] {
			s.sendDisplays(0, "not_found")
			return nil
		}
		s.host.busy = true
		go s.removeVirtual(d.ID)
	default:
		return errors.New("invalid virtual display action")
	}
	return nil
}

func (s *session2) addVirtual(width, height int, scale float64) {
	id, err := s.sys.Virtual.Add(width, height, scale)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.host.busy = false
	if s.stopped {
		return // finishHost 会删掉它
	}
	defer s.releaseVirtualIfNeeded()
	if err != nil {
		s.sys.Record("virtual display failed")
		s.sendDisplays(0, "failed")
		return
	}
	s.host.virtual[id] = true
	if !s.canControl {
		return
	}
	s.sys.Record("virtual display added")
	s.refreshDisplays(id)
}

func (s *session2) removeVirtual(id uint32) {
	s.leaveDisplay(id)
	err := s.sys.Virtual.Remove(id)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.host.busy = false
	if s.stopped {
		return
	}
	defer s.releaseVirtualIfNeeded()
	if err != nil {
		if s.host.dropping {
			s.cancel(errors.New("无法释放虚拟显示器，共享已停止。"))
			return
		}
		s.sendDisplays(0, "failed")
		return
	}
	delete(s.host.virtual, id)
	s.sys.Record("virtual display removed")
	s.refreshDisplays(0)
}

// 撤权可能发生在驱动程序增减屏幕期间。等这一项操作结束后再清理一次。
func (s *session2) releaseVirtualIfNeeded() {
	if !s.stopped && !s.canControl && !s.host.busy && !s.host.dropping && len(s.host.virtual) > 0 {
		s.host.dropping = true
		go s.dropVirtual()
	}
}

// dropVirtual 在会话降为只能查看后删掉全部虚拟屏。
func (s *session2) dropVirtual() {
	s.mu.Lock()
	ids := make([]uint32, 0, len(s.host.virtual))
	for id := range s.host.virtual {
		ids = append(ids, id)
	}
	s.mu.Unlock()
	for _, id := range ids {
		s.removeVirtual(id)
	}
}

// leaveDisplay 把画面从 id 切到别的显示器，等新画面出来再返回：正在采集的屏幕先消失会断开采集。
func (s *session2) leaveDisplay(id uint32) {
	s.mu.Lock()
	if s.display.ID != id {
		s.mu.Unlock()
		return
	}
	for _, d := range s.displays {
		if d.ID != id && (d.Main || s.display.ID == id) {
			s.display = d
		}
	}
	s.push(s.nextConfig())
	want := s.cfg.Seq
	s.mu.Unlock()
	deadline := time.NewTimer(displaySwitchWait)
	defer deadline.Stop()
	tick := time.NewTicker(20 * time.Millisecond)
	defer tick.Stop()
	for {
		s.mu.Lock()
		done := s.stopped || s.shown.Seq >= want
		s.mu.Unlock()
		if done {
			return
		}
		select {
		case <-deadline.C:
			return
		case <-tick.C:
		}
	}
}

// refreshDisplays 重读显示器。加减虚拟屏会挪动其他屏幕，编号也可能变；画面和输入继续跟着原来那一块。
// 没有接显示器的 Mac 上，系统的占位屏会被虚拟屏顶掉，这时改看主显示器。
func (s *session2) refreshDisplays(added uint32) {
	displays, err := s.sys.Displays()
	if err != nil || len(displays) == 0 {
		s.cancel(errors.New("显示器状态已改变，共享已停止。"))
		return
	}
	find := func(id uint32) (screen.Display, bool) {
		for _, d := range displays {
			if d.ID == id {
				return d, true
			}
		}
		return screen.Display{}, false
	}
	s.displays = displays
	if d, ok := find(s.input.display.ID); ok {
		s.input.display = d
	} else {
		s.input.reset() // 等新屏的首帧写出后再映射过去
	}
	current, ok := find(s.display.ID)
	if !ok {
		current = displays[0]
	}
	s.display = current
	index := 0
	if d, ok := find(added); ok {
		index = d.Index
	}
	s.sendDisplays(index, "")
	s.push(s.nextConfig())
}

func (s *session2) sendDisplays(added int, reason string) {
	list := ShareDisplays(s.displays)
	for i, d := range s.displays {
		list[i].Virtual = s.host.virtual[d.ID]
	}
	msg := map[string]any{"type": "displays", "displays": list, "display": s.display.Index}
	if added > 0 {
		msg["added"] = added
	}
	if reason != "" {
		msg["reason"] = reason
	}
	s.send(msg)
}

// imagesOn 要求控制端明确打开过：旧控制端不认识图片帧。
func (s *session2) imagesOn() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.clipActive() && s.host.images
}

// readImage 在 clipMu 下由剪贴板轮询调用。没有文字时才看有没有图片，发送在另一个协程里。
func (s *session2) readImage(epoch uint64) bool {
	cb := s.imageClipboard()
	if cb == nil || !s.imagesOn() {
		return false
	}
	img, err := cb.ReadImage()
	if err != nil || img.Concealed || len(img.PNG) == 0 || img.Count != s.clipCount {
		return false
	}
	if len(img.PNG) > screen.MaxClipboardImage {
		s.mu.Lock()
		s.send(map[string]any{"type": "clipboard_state", "enabled": true, "reason": "image_too_large"})
		s.mu.Unlock()
		return true
	}
	s.clipLast = "" // 之后再复制同一段文字也要发
	s.stopImage()
	stop := make(chan struct{})
	s.host.imageStop = stop
	s.host.imageID++
	go s.sendImage(s.host.imageID, img.PNG, epoch, stop)
	return true
}

// stopImage 放弃正在发的图片，在 clipMu 下调用。
func (s *session2) stopImage() {
	if s.host.imageStop != nil {
		close(s.host.imageStop)
		s.host.imageStop = nil
	}
}

func (s *session2) sendImage(id byte, data []byte, epoch uint64, stop <-chan struct{}) {
	timeout := time.NewTimer(imageAckTimeout)
	defer timeout.Stop()
	size := len(data)
	flags, inFlight := byte(wire.ImageFirst), 0
	for len(data) > 0 {
		for inFlight >= wire.ImageWindow {
			select {
			case acked := <-s.host.imageAck:
				if acked == id {
					inFlight--
					timeout.Reset(imageAckTimeout)
				}
			case <-timeout.C:
				return
			case <-stop:
				return
			case <-s.ctx.Done():
				return
			}
		}
		s.mu.Lock()
		on := s.clipActive() && s.host.images && s.clipEpoch == epoch
		s.mu.Unlock()
		if !on {
			return
		}
		n := min(len(data), wire.ImageChunkBytes)
		if n == len(data) {
			flags |= wire.ImageLast
		}
		chunk := append([]byte{id, flags}, data[:n]...)
		select {
		case s.host.imageOut <- chunk:
		case <-stop:
			return
		case <-s.ctx.Done():
			return
		}
		data, flags = data[n:], 0
		inFlight++
	}
	s.sys.Record(fmt.Sprintf("clipboard image to controller: %d bytes", size))
}

func (s *session2) imageAcked(id float64) {
	if id < 0 || id > 255 || id != math.Trunc(id) {
		return
	}
	select {
	case s.host.imageAck <- byte(id):
	default:
	}
}

// receiveImage 收控制端发来的图片分段，收齐后写进本机剪贴板。每段都确认一次，最后一段带上结果。
func (s *session2) receiveImage(p []byte) error {
	if len(p) <= wire.ImageHeaderBytes {
		return &ProtocolError{"short clipboard image frame"}
	}
	h := &s.host
	id, flags := p[0], p[1]
	if !s.imagesOn() {
		h.inOpen = false
		h.in = bytes.Buffer{}
		return nil
	}
	if flags&wire.ImageFirst != 0 {
		h.inID, h.inOpen = id, true
		h.in = bytes.Buffer{}
	}
	if !h.inOpen || id != h.inID {
		return nil // 已放弃的那张图片剩下的分段
	}
	if h.in.Len()+len(p)-wire.ImageHeaderBytes > screen.MaxClipboardImage {
		return &ProtocolError{"clipboard image exceeds the limit"}
	}
	h.in.Write(p[wire.ImageHeaderBytes:])
	ack := map[string]any{"type": "image_ack", "id": id}
	if flags&wire.ImageLast != 0 {
		data := h.in.Bytes()
		h.inOpen = false
		h.in = bytes.Buffer{}
		ack["done"] = true
		ack["ok"] = s.writeImage(data)
	}
	s.mu.Lock()
	s.send(ack)
	s.mu.Unlock()
	return nil
}

func (s *session2) writeImage(data []byte) bool {
	c, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil || c.Width < 1 || c.Height < 1 || c.Width*c.Height > maxImagePixels {
		return false
	}
	s.clipMu.Lock()
	defer s.clipMu.Unlock()
	s.stopImage()
	count, err := s.imageClipboard().WriteImage(data)
	if err != nil {
		return false
	}
	s.clipSelf, s.clipCount, s.clipLast = count, count, ""
	s.sys.Record(fmt.Sprintf("clipboard image from controller: %d bytes", len(data)))
	return true
}
