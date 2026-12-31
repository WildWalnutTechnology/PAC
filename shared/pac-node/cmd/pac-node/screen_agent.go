package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"time"
	"unicode/utf8"

	"github.com/wuzihuang/pac/pac-node/internal/screen"
	"github.com/wuzihuang/pac/pac-node/internal/version"
)

// Agent 工具在设备上的那一半（契约第 10 节）：窗口、剪贴板，以及「本机有人在用时先让路」。

const (
	// userActiveWithin：最近这么久里有真实的键鼠输入，就算有人在用。
	userActiveWithin = time.Second
	// userWait：有人在用时最多等这么久，还在用就回 user_active。
	userWait = 3 * time.Second
	userPoll = 250 * time.Millisecond
	// syntheticSlack：自己发的最后一个事件之后这么久之内的输入，算作自己的。
	syntheticSlack = 80 * time.Millisecond
	// inputCountLag: macOS 27 updates the input counters and the idle clock only
	// twice a second. Older versions do it at once.
	inputCountLag = 600 * time.Millisecond
)

// syntheticStamp 只记最后一个成功派发的事件，不能把等待中的真实输入也记成 Agent 的。
// 系统分不清 HID 层注入的事件和真实的键鼠。远控会话转来的操作不记在这里——那是人在用。
type syntheticStamp struct {
	From time.Time `json:"from"`
	To   time.Time `json:"to"`
}

func (c *screenCmd) stampPath() string {
	if c.config == "" {
		return ""
	}
	return c.config + ".input"
}

func (c *screenCmd) markSynthetic(from, to time.Time) {
	path := c.stampPath()
	if path == "" {
		return
	}
	b, _ := json.Marshal(syntheticStamp{From: from.UTC(), To: to.UTC()})
	_ = os.WriteFile(path, append(b, '\n'), 0o600)
}

func (c *screenCmd) lastSynthetic() (stamp syntheticStamp) {
	if path := c.stampPath(); path != "" {
		if b, err := os.ReadFile(path); err == nil {
			_ = json.Unmarshal(b, &stamp)
		}
	}
	return stamp
}

// inputWatch notices a person during a batch by counting events. The idle clock
// cannot do that alone: every event of the batch resets it.
type inputWatch struct {
	count        func() screen.InputCounts // nil where there are no counters.
	base, posted screen.InputCounts
}

func (c *screenCmd) watchInput() inputWatch {
	w := inputWatch{count: c.sys.inputCounts}
	if w.count != nil {
		// The events of the previous batch would look like a person if they
		// were counted after this.
		if wait := inputCountLag - c.now().Sub(c.lastSynthetic().To); wait > 0 {
			c.sys.sleep(min(wait, inputCountLag))
		}
		w.base = w.count()
	}
	return w
}

func (w *inputWatch) person() bool {
	return w.count != nil && w.count().Exceeds(w.base, w.posted)
}

// takenOver finds a person whose input the counters did not show before the last
// event of a finished batch. Settling and the picture take most of the wait.
func (c *screenCmd) takenOver() bool {
	if c.watch.count == nil {
		return false
	}
	if wait := inputCountLag - c.now().Sub(c.lastSynthetic().To); wait > 0 {
		c.sys.sleep(min(wait, inputCountLag))
	}
	return c.watch.person()
}

// userActive 说本机最近一秒里有没有真实的键鼠输入（不算 `screen input` 自己刚发的）。
func (c *screenCmd) userActive() bool {
	return c.userActiveSince(syntheticStamp{}, time.Time{})
}

func (c *screenCmd) userActiveSince(sent syntheticStamp, observed time.Time) bool {
	if c.sys.sinceInput == nil {
		return false
	}
	idle, err := c.sys.sinceInput()
	if err != nil {
		return c.sys.windowsDesktop || !observed.IsZero()
	}
	now := c.now()
	last := now.Add(-idle)
	// Both timestamps are from this computer. A person may have taken over and stopped
	// again while the model was thinking or while a long wait action was running.
	if !observed.IsZero() && (observed.After(now) ||
		(last.After(observed.Add(16*time.Millisecond)) && last.After(sent.To.Add(syntheticSlack)))) {
		return true
	}
	if idle >= userActiveWithin {
		return false
	}
	if sent.To.IsZero() {
		sent = c.lastSynthetic()
	}
	if last.After(sent.To.Add(syntheticSlack)) {
		return true
	}
	// Windows' idle clock is quantized to a system tick. On macOS the clock may
	// not show our last event yet, only an earlier one.
	return c.sys.inputCounts == nil && last.Before(sent.From.Add(-16*time.Millisecond))
}

// yieldToUser：有人在用就等，最多 3 秒；还在用就回 user_active，什么都不发。
func (c *screenCmd) yieldToUser() error {
	for waited := time.Duration(0); ; waited += userPoll {
		if !c.userActive() {
			return nil
		}
		if waited >= userWait {
			return screen.Errorf(screen.CodeUserActive, "someone is using this device's keyboard or mouse right now, so no input was sent; try again later or ask them")
		}
		c.sys.sleep(userPoll)
	}
}

// The first-use notification and OS display checks can block. Recheck just
// before changing focus or sending input, even if the person is idle again.
func (c *screenCmd) beforeFirstInput(observed time.Time) error {
	if err := screen.RequireOn(c.config); err != nil {
		return err
	}
	if c.userActiveSince(syntheticStamp{}, observed) {
		return screen.Errorf(screen.CodeUserActive, "a person used this device; no input was sent")
	}
	return nil
}

// Only remember releases for downs actually posted by this batch. A successful
// explicit mouse_down may intentionally span commands. Windows submits each
// complete chord in one SendInput packet and manages partial packets itself.
type inputHolds []screen.Event

func (h *inputHolds) track(e screen.Event, windows bool) {
	var release screen.Event
	switch e.Kind {
	case "key_down", "key_up":
		if windows {
			return
		}
		release = screen.Event{Kind: "key_up", Key: e.Key, Code: e.Code}
	case "mouse_down", "mouse_up":
		release = screen.Event{Kind: "mouse_up", Button: e.Button}
	default:
		return
	}
	for i, old := range *h {
		if old.Kind == release.Kind && old.Code == release.Code && old.Button == release.Button {
			if e.Kind == release.Kind {
				*h = slices.Delete(*h, i, i+1)
			}
			return
		}
	}
	if e.Kind != release.Kind {
		*h = append(*h, release)
	}
}

// A revoked switch or user takeover stops the batch, but must not leave a drag
// or modifier held. Never replay a business action or target a new desktop.
func (c *screenCmd) interruptInput(d screen.Display, held inputHolds, cause error, partial bool, completed int) error {
	if len(held) == 0 && !partial {
		return cause
	}
	stopped := screen.PartialInput(screen.CodeOf(cause), "")
	if err := c.releaseHeld(d, held, cause); err != nil {
		c.record("input interrupted: release unavailable", err)
		stopped = screen.PartialInput(screen.CodeOf(cause), screen.CodeOf(err))
	} else if e, ok := cause.(*screen.Error); ok && e.Code == screen.CodePartialInput {
		stopped = e // Preserve any failed keyboard cleanup reported by SendInput.
	}
	stopped.Completed = completed
	return stopped
}

func (c *screenCmd) releaseHeld(d screen.Display, held inputHolds, cause error) error {
	if len(held) == 0 {
		return nil
	}
	switch screen.CodeOf(cause) {
	case screen.CodeDesktopUnavailable, screen.CodeSnapshotRequired, screen.CodeAccessibility, screen.CodeScreenRecording:
		return cause
	}
	if c.sys.checkDisplay == nil || c.sys.releaseInput == nil {
		return screen.Errorf(screen.CodeUnsupported, "input release unavailable")
	}
	var failed error
	for i := len(held) - 1; i >= 0; i-- {
		if err := c.sys.checkDisplay(d, false); err != nil {
			return err
		}
		if err := c.sys.releaseInput(held[i]); err != nil {
			if screen.CodeOf(err) != screen.CodeInternal {
				return err
			}
			failed = err // Still try the remaining releases, never repeat the failed one.
		}
	}
	return failed
}

// windowList 列出窗口；focus >= 0 时把那个窗口提到最前。
func (c *screenCmd) windowList(maxWidth int, focus int64) (map[string]any, error) {
	command := "windows"
	if focus >= 0 {
		command = fmt.Sprintf("windows focus %d", focus)
	}
	// 标题要有屏幕录制许可；把窗口提到最前要有辅助功能许可。
	if err := c.gate(true, focus >= 0); err != nil {
		c.record(command, err)
		return nil, err
	}
	windows, err := c.sys.windows()
	if err != nil {
		c.record(command, err)
		return nil, err
	}
	displays, err := c.sys.displays()
	if err != nil {
		c.record(command, err)
		return nil, err
	}
	for i := range windows {
		placeWindow(&windows[i], displays, maxWidth)
	}
	if focus < 0 {
		c.record(fmt.Sprintf("%s: %d", command, len(windows)), nil)
		return map[string]any{"windows": windows, "maxWidth": effectiveMaxWidth(maxWidth)}, nil
	}
	for _, w := range windows {
		if int64(w.ID) != focus {
			continue
		}
		if err := c.yieldToUser(); err != nil {
			c.record(command, err)
			return nil, err
		}
		observed := c.now()
		c.announce()
		if c.sys.checkDisplay != nil {
			target, checkErr := screen.PickDisplay(displays, w.Display)
			if checkErr == nil {
				checkErr = c.sys.checkDisplay(target, true)
			}
			if checkErr != nil {
				c.record(command, checkErr)
				return nil, checkErr
			}
		}
		if err := c.beforeFirstInput(observed); err != nil {
			c.record(command, err)
			return nil, err
		}
		raised, err := c.sys.focus(w)
		c.record(command, err)
		if err != nil {
			return nil, err
		}
		return map[string]any{"focused": w.ID, "raised": raised, "window": w, "maxWidth": effectiveMaxWidth(maxWidth)}, nil
	}
	err = screen.Errorf(screen.CodeInvalid, "no visible window %d; list them again with `%s screen windows`", focus, version.CommandName)
	c.record(command, err)
	return nil, err
}

func effectiveMaxWidth(maxWidth int) int {
	if maxWidth <= 0 {
		return screen.DefaultMaxWidth
	}
	return maxWidth
}

// placeWindow 算窗口在哪块显示器上（按中心点），并把位置换成那块显示器截图的像素坐标。
func placeWindow(w *screen.Window, displays []screen.Display, maxWidth int) {
	d, ok := screen.DisplayAt(displays, w.Points.X+w.Points.Width/2, w.Points.Y+w.Points.Height/2)
	if !ok {
		return
	}
	space := screen.SpaceFor(d, maxWidth)
	x0, y0 := space.FromPoint(w.Points.X, w.Points.Y)
	x1, y1 := space.FromPoint(w.Points.X+w.Points.Width, w.Points.Y+w.Points.Height)
	w.Display = d.Index
	w.Bounds = screen.Rect{X: x0, Y: y0, Width: x1 - x0, Height: y1 - y0}
}

// clipboardGate：剪贴板和截屏一样归「允许云电脑查看屏幕并操作键鼠」这个开关管。
func (c *screenCmd) clipboardGate() (screen.Clipboard, error) {
	if err := c.gate(c.sys.windowsDesktop, false); err != nil {
		return nil, err
	}
	return c.sys.clipboard()
}

func (c *screenCmd) clipboardGet() (map[string]any, error) {
	cb, err := c.clipboardGate()
	if err != nil {
		c.record("clipboard get", err)
		return nil, err
	}
	text, err := cb.Read()
	if err == nil && text.Concealed {
		err = screen.Errorf(screen.CodeClipboardConcealed, "the clipboard holds content marked as concealed or transient (for example from a password manager), so it is not returned")
	}
	if err == nil && len(text.Text) > screen.MaxClipboardBytes {
		err = screen.Errorf(screen.CodeInvalid, "the clipboard text is larger than 1 MiB")
	}
	if err != nil {
		c.record("clipboard get", err)
		return nil, err
	}
	chars := utf8.RuneCountInString(text.Text)
	c.announce()
	c.record(fmt.Sprintf("clipboard get: %d chars", chars), nil)
	return map[string]any{"text": text.Text, "chars": chars}, nil
}

func (c *screenCmd) clipboardSet() (map[string]any, error) {
	data, err := io.ReadAll(io.LimitReader(c.stdin, screen.MaxClipboardBytes+1))
	if err != nil {
		return nil, screen.Errorf(screen.CodeInvalid, "cannot read the text: %v", err)
	}
	if len(data) > screen.MaxClipboardBytes {
		return nil, screen.Errorf(screen.CodeInvalid, "the text is larger than 1 MiB")
	}
	if !utf8.Valid(data) {
		return nil, screen.Errorf(screen.CodeInvalid, "the text is not UTF-8")
	}
	cb, err := c.clipboardGate()
	if err != nil {
		c.record("clipboard set", err)
		return nil, err
	}
	if _, err := cb.Write(string(data)); err != nil {
		c.record("clipboard set", err)
		return nil, err
	}
	chars := utf8.RuneCount(data)
	c.announce()
	c.record(fmt.Sprintf("clipboard set: %d chars", chars), nil)
	return map[string]any{"chars": chars}, nil
}

// grants 列出或撤销记住的控制端。App 自带的节点存在状态目录（开关文件所在的目录）。
func (c *screenCmd) grants(revoke string) (map[string]any, error) {
	if c.config != "" {
		screen.SetShareGrantDir(filepath.Dir(c.config))
	}
	if revoke != "" {
		if err := screen.RevokeShareGrant(revoke); err != nil {
			return nil, screen.Errorf(screen.CodeInvalid, "%v", err)
		}
		c.record("share grant revoked", nil)
		return map[string]any{"revoked": revoke}, nil
	}
	if !screen.ShareStoreAvailable() {
		return map[string]any{"grants": []screen.ShareGrant{}, "store": false}, nil
	}
	list, err := screen.ListShareGrants()
	if err != nil {
		return nil, screen.Errorf(screen.CodeInternal, "%v", err)
	}
	if list == nil {
		list = []screen.ShareGrant{}
	}
	return map[string]any{"grants": list, "store": true}, nil
}
