package screen

import (
	"fmt"
	"strings"
)

// Modifier 是一个修饰键。
type Modifier string

const (
	ModCommand Modifier = "cmd"
	ModControl Modifier = "ctrl"
	ModOption  Modifier = "alt"
	ModShift   Modifier = "shift"
	ModFn      Modifier = "fn"
)

var modifierNames = map[string]Modifier{
	"cmd": ModCommand, "command": ModCommand, "meta": ModCommand, "super": ModCommand, "win": ModCommand,
	"ctrl": ModControl, "control": ModControl,
	"alt": ModOption, "option": ModOption, "opt": ModOption,
	"shift": ModShift,
	"fn":    ModFn,
}

// 修饰键自己的键码（左边那个）。
var modifierCodes = map[Modifier]int{ModCommand: 55, ModShift: 56, ModOption: 58, ModControl: 59, ModFn: 63}

func modifierOf(name string) (Modifier, bool) {
	m, ok := modifierNames[strings.ToLower(strings.TrimSpace(name))]
	return m, ok
}

// keyCodes 是 macOS 的虚拟键码（ANSI 键盘布局上的位置）。
var keyCodes = map[string]int{
	"a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11,
	"q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "o": 31, "u": 32, "i": 34, "p": 35,
	"l": 37, "j": 38, "k": 40, "n": 45, "m": 46,
	"1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29,
	"=": 24, "equal": 24, "-": 27, "minus": 27, "]": 30, "[": 33, "'": 39, ";": 41, "\\": 42,
	",": 43, "comma": 43, "/": 44, "slash": 44, ".": 47, "period": 47, "`": 50, "grave": 50,
	"plus":   24,
	"return": 36, "enter": 36, "tab": 48, "space": 49, "delete": 51, "backspace": 51,
	"escape": 53, "esc": 53, "forwarddelete": 117, "del": 117, "capslock": 57,
	"home": 115, "end": 119, "pageup": 116, "pagedown": 121, "page_up": 116, "page_down": 121,
	"left": 123, "right": 124, "down": 125, "up": 126,
	"f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100,
	"f9": 101, "f10": 109, "f11": 103, "f12": 111,
}

// Chord 是一次按键：修饰键加一个键。
type Chord struct {
	Modifiers []Modifier
	Key       string
	Code      int
}

// ParseChord 读 "cmd+space"、"Return"、"ctrl+shift+a" 这样的写法；键名不分大小写。"plus" 是加号键。
func ParseChord(keys string) (Chord, error) {
	var c Chord
	parts := strings.Split(strings.TrimSpace(keys), "+")
	if len(parts) == 0 || strings.TrimSpace(keys) == "" {
		return c, fmt.Errorf("keys is required, like cmd+space or Return")
	}
	seen := map[Modifier]bool{}
	for i, raw := range parts {
		name := strings.ToLower(strings.TrimSpace(raw))
		if i < len(parts)-1 {
			m, ok := modifierOf(name)
			if !ok {
				return c, fmt.Errorf("unknown modifier %q in %q; use cmd, ctrl, alt, shift or fn", raw, keys)
			}
			if !seen[m] {
				seen[m] = true
				c.Modifiers = append(c.Modifiers, m)
			}
			continue
		}
		if name == "plus" && !seen[ModShift] {
			// 加号在 ANSI 布局上是 shift 加等号键。
			seen[ModShift] = true
			c.Modifiers = append(c.Modifiers, ModShift)
		}
		code, ok := keyCodes[name]
		if !ok {
			if _, isMod := modifierOf(name); isMod {
				return c, fmt.Errorf("%q has only modifiers; add a key, like cmd+space", keys)
			}
			return c, fmt.Errorf("unknown key %q in %q", raw, keys)
		}
		c.Key, c.Code = name, code
	}
	return c, nil
}
