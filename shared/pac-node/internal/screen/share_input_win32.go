package screen

// The protocol switches pointer coordinates only after the next monitor's
// first frame is delivered. The previous display remains valid until then.
func winShareDisplay(displays []Display, e Event) Display {
	for _, d := range displays {
		if e.X >= d.X && e.X < d.X+d.Width && e.Y >= d.Y && e.Y < d.Y+d.Height {
			return d
		}
	}
	return Display{}
}

// Remote input carries physical key codes, including independent modifier
// presses and releases. Agent input, by contrast, posts a whole chord at once.
var remoteWinKeys = func() map[int]win32Input {
	keys := make(map[int]win32Input)
	for name, code := range keyCodes {
		if vk := win32VK(name); vk != 0 && name != "delete" {
			keys[code] = win32VirtualKey(vk, 0)
		}
	}
	for code, vk := range map[int]uint16{
		56: 0xa0, 60: 0xa1, 59: 0xa2, 58: 0xa4, 55: 0x5b, 10: 0xe2,
		105: 0x7c, 107: 0x7d, 113: 0x7e, 106: 0x7f, 64: 0x80, 79: 0x81, 80: 0x82, 90: 0x83,
		65: 0x6e, 69: 0x6b, 78: 0x6d, 67: 0x6a, 81: 0x92, 93: 0xdc, 94: 0xe2,
	} {
		keys[code] = win32VirtualKey(vk, 0)
	}
	for code, vk := range map[int]uint16{54: 0x5c, 62: 0xa3, 61: 0xa5, 114: 0x2d, 76: 0x0d, 75: 0x6f, 71: 0x90} {
		keys[code] = win32VirtualKey(vk, winExtended)
	}
	for i, code := range [...]int{82, 83, 84, 85, 86, 87, 88, 89, 91, 92} {
		keys[code] = win32VirtualKey(uint16(0x60+i), 0)
	}
	return keys
}()

func win32RemoteInput(e Event, desktop Rect, cleanup bool) (win32Input, error) {
	if cleanup && e.Kind != "key_up" && e.Kind != "mouse_up" {
		return win32Input{}, ErrShareRefused
	}
	switch e.Kind {
	case "key_down", "key_up":
		in, ok := remoteWinKeys[e.Code]
		if !ok {
			return win32Input{}, Errorf(CodeInvalid, "unsupported Windows physical key")
		}
		if e.Kind == "key_up" {
			in.data.y |= winKeyUp
		}
		return in, nil
	case "mouse_up":
		if cleanup {
			return win32ReleaseButton(e)
		}
	}
	return win32Mouse(e, desktop)
}

// Remotescreen serializes Post and resets held keys at teardown. Remember
// successful downs so cleanup cannot release unrelated local input.
type winShareInput struct {
	allowed func() error
	send    func(Event, bool) error
	keys    map[int]bool
	buttons map[string]bool
	// 精确滚动换算后剩下的零头，留给下一次。
	restX, restY int
}

func (s *winShareInput) post(e Event) error {
	release := e.Kind == "key_up" || e.Kind == "mouse_up"
	if e.Kind == "key_up" && !s.keys[e.Code] || e.Kind == "mouse_up" && !s.buttons[e.Button] {
		return nil
	}
	err := s.allowed()
	if err != nil && !release {
		return err
	}
	if e.Kind == "scroll" {
		return s.scroll(e)
	}
	if sendErr := s.send(e, err != nil); sendErr != nil {
		return sendErr
	}
	switch e.Kind {
	case "key_down":
		s.keys[e.Code] = true
	case "mouse_down":
		s.buttons[e.Button] = true
	case "key_up":
		delete(s.keys, e.Code)
	case "mouse_up":
		delete(s.buttons, e.Button)
	}
	return err
}

// 一个 MOUSEINPUT 只能带一个方向，斜着滚动时分两次发。
func (s *winShareInput) scroll(e Event) error {
	if e.Precise {
		e.DX, s.restX = win32Wheel(e.DX, s.restX)
		e.DY, s.restY = win32Wheel(e.DY, s.restY)
	}
	dx := e.DX
	e.DX = 0
	if e.DY != 0 {
		if err := s.send(e, false); err != nil {
			return err
		}
	}
	if dx == 0 {
		return nil
	}
	e.DX, e.DY = dx, 0
	return s.send(e, false)
}
