package screen

import (
	"math"
	"slices"
	"unicode/utf16"
	"unsafe"
)

// WTSINFOEXW 的前缀。Level1 联合体按 LARGE_INTEGER 的 8 字节边界对齐。
type win32Session struct {
	level, _                     uint32
	sessionID, connection, flags uint32
}

func (s *win32Session) unlocked(size uint32) bool {
	const wtsActive, wtsUnlocked = 0, 1
	return s != nil && uintptr(size) >= unsafe.Sizeof(*s) && s.level == 1 &&
		s.sessionID != 0 && s.connection == wtsActive && s.flags == wtsUnlocked
}

// Win32 INPUT 的联合体按 MOUSEINPUT 对齐。KEYBDINPUT 的前两个 WORD
// (wVk, wScan) 占第一个 DWORD，dwFlags 占第二个，其余字段均为 0。
type win32Input struct {
	kind uint32
	data struct {
		x, y, wheel, flags, time uint32
		extra                    uintptr
	}
}

const (
	winExtended = 1
	winKeyUp    = 2
	winUnicode  = 4
)

func win32Key(vk, scan uint16, flags uint32) win32Input {
	var in win32Input
	in.kind = 1 // INPUT_KEYBOARD
	in.data.x = uint32(vk) | uint32(scan)<<16
	in.data.y = flags
	return in
}

func win32VK(name string) uint16 {
	if len(name) == 1 {
		switch ch := name[0]; {
		case ch >= 'a' && ch <= 'z':
			return uint16(ch - 'a' + 'A')
		case ch >= '0' && ch <= '9':
			return uint16(ch)
		}
	}
	return win32KeyNames[name]
}

var win32KeyNames = map[string]uint16{
	"ctrl": 0x11, "alt": 0x12, "shift": 0x10, "cmd": 0x5b,
	"return": 0x0d, "enter": 0x0d, "tab": 0x09, "space": 0x20,
	"escape": 0x1b, "esc": 0x1b, "backspace": 0x08, "capslock": 0x14,
	"delete": 0x2e, "del": 0x2e, "forwarddelete": 0x2e,
	"pageup": 0x21, "page_up": 0x21, "pagedown": 0x22, "page_down": 0x22,
	"end": 0x23, "home": 0x24, "left": 0x25, "up": 0x26, "right": 0x27, "down": 0x28,
	"f1": 0x70, "f2": 0x71, "f3": 0x72, "f4": 0x73, "f5": 0x74, "f6": 0x75,
	"f7": 0x76, "f8": 0x77, "f9": 0x78, "f10": 0x79, "f11": 0x7a, "f12": 0x7b,
	";": 0xba, "=": 0xbb, "equal": 0xbb, "plus": 0xbb, ",": 0xbc, "comma": 0xbc,
	"-": 0xbd, "minus": 0xbd, ".": 0xbe, "period": 0xbe, "/": 0xbf, "slash": 0xbf,
	"`": 0xc0, "grave": 0xc0, "[": 0xdb, "\\": 0xdc, "]": 0xdd, "'": 0xde,
}

// 在第一个动作前检查整批事件，避免执行到一半才发现 Windows 无法发 Fn。
func validateWin32Plan(events []Event) error {
	for _, e := range events {
		if e.Kind == "key_down" && win32VK(e.Key) == 0 {
			return Errorf(CodeInvalid, "Windows does not support key %q", e.Key)
		}
		for i, m := range e.Modifiers {
			if win32VK(string(m)) == 0 {
				return Errorf(CodeInvalid, "Windows does not support modifier %q", m)
			}
			if slices.Contains(e.Modifiers[:i], m) {
				return Errorf(CodeInvalid, "repeated Windows modifier %q", m)
			}
		}
	}
	return nil
}

func win32VirtualKey(vk uint16, flags uint32) win32Input {
	if (vk >= 0x21 && vk <= 0x28) || vk == 0x2e || vk == 0x5b {
		flags |= winExtended
	}
	return win32Key(vk, 0, flags)
}

// 主键按下时一次提交整个组合键，省去其余事件的桌面检查和系统调用。
func win32ChordPart(e Event) bool {
	return e.Kind == "key_up" || (e.Kind == "key_down" && modifierCodes[Modifier(e.Key)] != 0)
}

func win32Inputs(e Event, desktop Rect) ([]win32Input, error) {
	if e.Kind == "text" {
		units := utf16.Encode([]rune(e.Text))
		inputs := make([]win32Input, 0, len(units)*2)
		for _, unit := range units {
			inputs = append(inputs, win32Key(0, unit, winUnicode), win32Key(0, unit, winUnicode|winKeyUp))
		}
		return inputs, nil
	}
	inputs := make([]win32Input, 0, 2+2*len(e.Modifiers))
	for _, m := range e.Modifiers {
		inputs = append(inputs, win32VirtualKey(win32VK(string(m)), 0))
	}
	if e.Kind == "key_down" {
		vk := win32VK(e.Key)
		inputs = append(inputs, win32VirtualKey(vk, 0), win32VirtualKey(vk, winKeyUp))
	} else {
		mouse, err := win32Mouse(e, desktop)
		if err != nil {
			return nil, err
		}
		inputs = append(inputs, mouse)
	}
	for i := len(e.Modifiers) - 1; i >= 0; i-- {
		inputs = append(inputs, win32VirtualKey(win32VK(string(e.Modifiers[i])), winKeyUp))
	}
	return inputs, nil
}

var win32ButtonDown = map[string]uint32{"left": 2, "right": 8, "middle": 32}

// A button-only release leaves the pointer at its current position. In
// particular, never reuse the ABSOLUTE | VIRTUALDESK | MOVE flags from a drag.
func win32ReleaseButton(e Event) (win32Input, error) {
	var in win32Input
	if e.Kind != "mouse_up" || win32ButtonDown[e.Button] == 0 {
		return in, Errorf(CodeInvalid, "expected a mouse button release")
	}
	in.data.flags = win32ButtonDown[e.Button] << 1
	return in, nil
}

// SendInput normally posts the complete packet. On a short write, only
// unwind keyboard downs in the accepted prefix, including Unicode pairs.
// The command's batch tracker owns the mouse button across packets.
func win32PendingKeys(posted []win32Input) []win32Input {
	var up []win32Input
	for _, in := range posted {
		if in.kind != 1 {
			continue
		}
		if in.data.y&winKeyUp == 0 {
			in.data.y |= winKeyUp
			up = append(up, in)
		} else if n := len(up); n > 0 && up[n-1] == in {
			up = up[:n-1]
		}
	}
	slices.Reverse(up)
	return up
}

// win32Wheel 把像素换成滚轮单位：100 像素是一格（120）。rest 是不足一个单位的余数，按 1/5 单位记。
func win32Wheel(px, rest int) (units, left int) {
	total := rest + px*6
	return total / 5, total % 5
}

func win32Mouse(e Event, desktop Rect) (win32Input, error) {
	// 绝对坐标对应整个虚拟桌面中目标像素的中心，左侧或上方的副屏原点为负。
	x, y := math.Floor(e.X)-desktop.X, math.Floor(e.Y)-desktop.Y
	if !(x >= 0 && y >= 0 && x < desktop.Width && y < desktop.Height) {
		return win32Input{}, Errorf(CodeSnapshotRequired, "screen layout changed; take another screenshot")
	}
	var in win32Input
	in.data.x = uint32((x + 0.5) * 65536 / desktop.Width)
	in.data.y = uint32((y + 0.5) * 65536 / desktop.Height)
	in.data.flags = 0x8000 | 0x4000 | 0x0001 // ABSOLUTE | VIRTUALDESK | MOVE
	switch e.Kind {
	case "mouse_move", "mouse_drag":
	case "mouse_down", "mouse_up":
		button := win32ButtonDown[e.Button]
		if button == 0 {
			return win32Input{}, Errorf(CodeInvalid, "unknown mouse button %q", e.Button)
		}
		if e.Kind == "mouse_up" {
			button <<= 1
		}
		in.data.flags |= button
	case "scroll":
		notch := 120
		if e.Precise {
			notch = 1 // 已由 win32Wheel 换成滚轮单位
		}
		if e.DX != 0 {
			in.data.flags |= 0x1000 // HWHEEL 为正向右，Plan 的 DX 为正向左。
			in.data.wheel = uint32(-notch * e.DX)
		} else {
			in.data.flags |= 0x0800
			in.data.wheel = uint32(notch * e.DY)
		}
	default:
		return win32Input{}, Errorf(CodeInvalid, "unknown input event %q", e.Kind)
	}
	return in, nil
}
