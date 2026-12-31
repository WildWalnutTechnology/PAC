package remotescreen

import (
	"errors"
	"strings"

	"github.com/wuzihuang/pac/pac-node/internal/screen"
)

type message struct {
	Type   string   `json:"type"`
	Kind   string   `json:"kind"`
	X      *float64 `json:"x"`
	Y      *float64 `json:"y"`
	Button *int     `json:"button"`
	Clicks int      `json:"clicks"`
	DX     int      `json:"dx"`
	DY     int      `json:"dy"`
	Code   string   `json:"code"`
	// Precise 时 DX、DY 是 CSS 像素，否则是行。
	Precise bool `json:"precise"`
}

type inputState struct {
	display screen.Display
	post    func(screen.Event) error
	buttons [3]bool
	keys    map[string]key
	x, y    float64
}

type key struct {
	code int
	mod  screen.Modifier
}

var modifiers = map[string]key{
	"ShiftLeft": {56, screen.ModShift}, "ShiftRight": {60, screen.ModShift},
	"MetaLeft": {55, screen.ModCommand}, "MetaRight": {54, screen.ModCommand},
	"AltLeft": {58, screen.ModOption}, "AltRight": {61, screen.ModOption},
	"ControlLeft": {59, screen.ModControl}, "ControlRight": {62, screen.ModControl},
}

var keyNames = map[string]string{
	"ArrowLeft": "left", "ArrowRight": "right", "ArrowUp": "up", "ArrowDown": "down",
	"Delete": "forwarddelete", "Backquote": "grave", "Quote": "'", "Semicolon": ";",
	"BracketLeft": "[", "BracketRight": "]", "Backslash": "\\",
	"Minus": "minus", "Equal": "equal", "Comma": "comma", "Period": "period", "Slash": "slash",
	"Enter": "enter", "Tab": "tab", "Space": "space", "Backspace": "backspace",
	"Escape": "escape", "CapsLock": "capslock", "Home": "home", "End": "end",
	"PageUp": "pageup", "PageDown": "pagedown",
}

var additionalCodes = map[string]int{
	"Insert": 114, "F12": 111, "F13": 105, "F14": 107, "F15": 113,
	"F16": 106, "F17": 64, "F18": 79, "F19": 80, "F20": 90,
	"Numpad0": 82, "Numpad1": 83, "Numpad2": 84, "Numpad3": 85, "Numpad4": 86,
	"Numpad5": 87, "Numpad6": 88, "Numpad7": 89, "Numpad8": 91, "Numpad9": 92,
	"NumpadEnter": 76, "NumpadDecimal": 65, "NumpadAdd": 69, "NumpadSubtract": 78,
	"NumpadMultiply": 67, "NumpadDivide": 75, "NumpadEqual": 81, "NumLock": 71,
	"IntlBackslash": 10, "IntlYen": 93, "IntlRo": 94,
}

func physicalKey(code string) (key, bool) {
	if k, ok := modifiers[code]; ok {
		return k, true
	}
	if n, ok := additionalCodes[code]; ok {
		return key{code: n}, true
	}
	name := keyNames[code]
	switch {
	case len(code) == 4 && strings.HasPrefix(code, "Key") && code[3] >= 'A' && code[3] <= 'Z':
		name = code[3:]
	case len(code) == 6 && strings.HasPrefix(code, "Digit") && code[5] >= '0' && code[5] <= '9':
		name = code[5:]
	case strings.HasPrefix(code, "F") && len(code) <= 3:
		name = code
	}
	if name == "" {
		return key{}, false
	}
	c, err := screen.ParseChord(name)
	return key{code: c.Code}, err == nil
}

func (s *inputState) flags() []screen.Modifier {
	var flags []screen.Modifier
	for _, k := range s.keys {
		if k.mod != "" {
			flags = append(flags, k.mod)
		}
	}
	return flags
}

var mouseButtons = [...]string{"left", "middle", "right"}

func (s *inputState) reset() {
	for code, k := range s.keys {
		delete(s.keys, code)
		_ = s.post(screen.Event{Kind: "key_up", Code: k.code, Modifiers: s.flags()})
	}
	for b, held := range s.buttons {
		if held {
			_ = s.post(screen.Event{Kind: "mouse_up", Button: mouseButtons[b], X: s.x, Y: s.y, Click: 1})
			s.buttons[b] = false
		}
	}
}

func (s *inputState) apply(m message) error {
	switch m.Kind {
	case "reset":
		s.reset()
		return nil
	case "keydown", "keyup":
		k, ok := physicalKey(m.Code)
		if !ok {
			// Multimedia and vendor-specific keys may have no corresponding Mac key.
			return nil
		}
		kind := "key_down"
		if m.Kind == "keyup" {
			if _, held := s.keys[m.Code]; !held {
				return nil
			}
			delete(s.keys, m.Code)
			kind = "key_up"
		} else {
			s.keys[m.Code] = k
		}
		err := s.post(screen.Event{Kind: kind, Code: k.code, Modifiers: s.flags()})
		if err != nil && m.Kind == "keyup" {
			s.keys[m.Code] = k // Retry the release during teardown.
		}
		return err
	case "move", "down", "up", "scroll":
	default:
		return errors.New("unknown input kind")
	}
	if m.X == nil || m.Y == nil || *m.X < 0 || *m.X > 1 || *m.Y < 0 || *m.Y > 1 {
		return errors.New("pointer coordinates must be within the shared display")
	}
	s.x = s.display.X + *m.X*(s.display.Width-1)
	s.y = s.display.Y + *m.Y*(s.display.Height-1)
	e := screen.Event{X: s.x, Y: s.y, Modifiers: s.flags()}
	switch m.Kind {
	case "move":
		e.Kind = "mouse_move"
		for b, held := range s.buttons {
			if held {
				e.Kind = "mouse_drag"
				e.Button = mouseButtons[b]
				break
			}
		}
	case "down", "up":
		if m.Button == nil || *m.Button < 0 || *m.Button >= len(mouseButtons) || m.Clicks < 0 || m.Clicks > 3 {
			return errors.New("invalid mouse button or click count")
		}
		e.Button = mouseButtons[*m.Button]
		e.Click = max(1, m.Clicks)
		down := m.Kind == "down"
		if down == s.buttons[*m.Button] {
			return nil
		}
		s.buttons[*m.Button] = down
		e.Kind = "mouse_" + m.Kind
	case "scroll":
		limit := 120
		if m.Precise {
			limit = 1200
		}
		if m.DX < -limit || m.DX > limit || m.DY < -limit || m.DY > limit {
			return errors.New("wheel delta too large")
		}
		e.Kind = "mouse_move"
		if err := s.post(e); err != nil {
			return err
		}
		e.Kind = "scroll"
		e.DX, e.DY, e.Precise = -m.DX, -m.DY, m.Precise
	}
	err := s.post(e)
	if err != nil && m.Kind == "up" {
		s.buttons[*m.Button] = true
	}
	return err
}
