package screen

import (
	"runtime"
	"unicode/utf16"
	"unicode/utf8"
)

// Event 是发给系统的一个事件；坐标是屏幕上的点。Plan 把动作排成事件，发送的一侧不再做判断。
type Event struct {
	// mouse_move mouse_down mouse_up mouse_drag scroll key_down key_up text wait
	Kind   string  `json:"kind"`
	X      float64 `json:"x,omitempty"`
	Y      float64 `json:"y,omitempty"`
	Button string  `json:"button,omitempty"`
	// Click 是第几次连击（双击的第二下是 2）。
	Click int `json:"click,omitempty"`
	// DX、DY 是滚动的行数；DY 为正是向上。
	DX int `json:"dx,omitempty"`
	DY int `json:"dy,omitempty"`
	// Precise 时 DX、DY 是像素（CSS px），方向不变。
	Precise   bool       `json:"precise,omitempty"`
	Key       string     `json:"key,omitempty"`
	Code      int        `json:"code,omitempty"`
	Modifiers []Modifier `json:"modifiers,omitempty"`
	// Text 是一次送进去的字。Redact 之后只剩 Chars。
	Text  string `json:"text,omitempty"`
	Chars int    `json:"chars,omitempty"`
	Ms    int    `json:"ms,omitempty"`
	// Action is the index of the action this event belongs to.
	Action int `json:"-"`
}

const (
	textChunkUnits      = 20
	win32TextChunkUnits = 100 // At most 200 key records in one SendInput call.
	dragSteps           = 12
)

// Plan 把动作换成事件序列。任何一步的坐标不在图里，整个调用都不执行。
func Plan(actions []Action, s Space) ([]Event, error) {
	return planForPlatform(actions, s, runtime.GOOS == "windows")
}

func planForPlatform(actions []Action, s Space, windows bool) ([]Event, error) {
	var out []Event
	wait := func(ms int) { out = append(out, Event{Kind: "wait", Ms: ms}) }
	for i, a := range actions {
		start := len(out)
		mods := make([]Modifier, 0, len(a.Modifiers))
		for _, name := range a.Modifiers {
			m, _ := modifierOf(name)
			mods = append(mods, m)
		}
		if len(mods) == 0 {
			mods = nil
		}
		var x, y float64
		if a.X != nil && a.Y != nil {
			var err error
			if x, y, err = s.ToPoint(*a.X, *a.Y); err != nil {
				return nil, Errorf(CodeInvalid, "action %d (%s): %v", i+1, a.Type, err)
			}
		}
		switch a.Type {
		case "move":
			out = append(out, Event{Kind: "mouse_move", X: x, Y: y})
		case "click":
			out = append(out, Event{Kind: "mouse_move", X: x, Y: y})
			wait(16)
			for n := 1; n <= a.Count; n++ {
				out = append(out, Event{Kind: "mouse_down", X: x, Y: y, Button: a.Button, Click: n, Modifiers: mods})
				wait(16)
				out = append(out, Event{Kind: "mouse_up", X: x, Y: y, Button: a.Button, Click: n, Modifiers: mods})
				wait(32)
			}
		case "mouse_down", "mouse_up":
			out = append(out, Event{Kind: "mouse_move", X: x, Y: y})
			wait(25)
			out = append(out, Event{Kind: a.Type, X: x, Y: y, Button: a.Button, Click: 1, Modifiers: mods})
		case "drag":
			tx, ty, err := s.ToPoint(*a.ToX, *a.ToY)
			if err != nil {
				return nil, Errorf(CodeInvalid, "action %d (drag): %v", i+1, err)
			}
			out = append(out, Event{Kind: "mouse_move", X: x, Y: y})
			wait(40)
			out = append(out, Event{Kind: "mouse_down", X: x, Y: y, Button: a.Button, Click: 1, Modifiers: mods})
			wait(80)
			for n := 1; n <= dragSteps; n++ {
				f := float64(n) / dragSteps
				out = append(out, Event{Kind: "mouse_drag", X: round2(x + (tx-x)*f), Y: round2(y + (ty-y)*f), Button: a.Button, Modifiers: mods})
				wait(15)
			}
			wait(60)
			out = append(out, Event{Kind: "mouse_up", X: tx, Y: ty, Button: a.Button, Click: 1, Modifiers: mods})
		case "scroll":
			out = append(out, Event{Kind: "mouse_move", X: x, Y: y})
			wait(16)
			e := Event{Kind: "scroll", X: x, Y: y, Modifiers: mods}
			switch a.Direction {
			case "up":
				e.DY = a.Amount
			case "down":
				e.DY = -a.Amount
			case "left":
				e.DX = a.Amount
			case "right":
				e.DX = -a.Amount
			}
			out = append(out, e)
		case "type":
			out = append(out, textEvents(a.Text, windows)...)
		case "key":
			c, err := ParseChord(a.Keys)
			if err != nil {
				return nil, Errorf(CodeInvalid, "action %d (key): %v", i+1, err)
			}
			for n := 0; n < a.Repeat; n++ {
				if windows {
					// SendInput releases the whole chord in the same packet. Phantom
					// key-up events would move the last-synthetic-input timestamp.
					out = append(out, Event{Kind: "key_down", Key: c.Key, Code: c.Code, Modifiers: c.Modifiers})
					wait(30)
					continue
				}
				var held []Modifier
				for _, m := range c.Modifiers {
					held = append(held, m)
					out = append(out, Event{Kind: "key_down", Key: string(m), Code: modifierCodes[m], Modifiers: append([]Modifier(nil), held...)})
				}
				out = append(out, Event{Kind: "key_down", Key: c.Key, Code: c.Code, Modifiers: c.Modifiers})
				wait(20)
				out = append(out, Event{Kind: "key_up", Key: c.Key, Code: c.Code, Modifiers: c.Modifiers})
				for j := len(c.Modifiers) - 1; j >= 0; j-- {
					m := c.Modifiers[j]
					held = held[:j]
					out = append(out, Event{Kind: "key_up", Key: string(m), Code: modifierCodes[m], Modifiers: append([]Modifier(nil), held...)})
				}
				wait(30)
			}
		case "wait":
			wait(a.Ms)
		}
		if len(out) > start && a.Type != "wait" && i < len(actions)-1 && actions[i+1].Type != "wait" {
			// Count the release delay once. Explicit waits replace the inter-action pause.
			if last := &out[len(out)-1]; last.Kind == "wait" {
				last.Ms = max(last.Ms, 32)
			} else {
				wait(32)
			}
		}
		for j := start; j < len(out); j++ {
			out[j].Action = i
		}
	}
	if windows {
		if err := validateWin32Plan(out); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func round2(v float64) float64 { return float64(int64(v*100+0.5)) / 100 }

// textEvents：换行和制表符按回车键、Tab 键发；其余的字不经过键盘布局，直接作为 Unicode 文字送
// （中文、表情都可以）。macOS 的每个事件最多 20 个 UTF-16 单元，Windows 用有界的批次。
func textEvents(text string, windows bool) []Event {
	var out []Event
	var chunk []rune
	limit := textChunkUnits
	if windows {
		limit = win32TextChunkUnits
	}
	units := 0
	flush := func() {
		if len(chunk) > 0 {
			out = append(out, Event{Kind: "text", Text: string(chunk), Chars: len(chunk)}, Event{Kind: "wait", Ms: 8})
			chunk, units = nil, 0
		}
	}
	key := func(name string) {
		flush()
		code := keyCodes[name]
		out = append(out, Event{Kind: "key_down", Key: name, Code: code})
		if !windows {
			out = append(out, Event{Kind: "key_up", Key: name, Code: code})
		}
		out = append(out, Event{Kind: "wait", Ms: 8})
	}
	for _, r := range text {
		switch r {
		case '\r':
			continue
		case '\n':
			key("return")
			continue
		case '\t':
			key("tab")
			continue
		}
		n := utf16.RuneLen(r)
		if n < 0 {
			r, n = utf8.RuneError, 1
		}
		if units+n > limit {
			flush()
		}
		chunk = append(chunk, r)
		units += n
	}
	flush()
	return out
}

// Redact 去掉事件里打的字，只留字数：--dry-run 的输出和任何记录都用它。
func Redact(events []Event) []Event {
	out := make([]Event, len(events))
	for i, e := range events {
		e.Text = ""
		out[i] = e
	}
	return out
}
