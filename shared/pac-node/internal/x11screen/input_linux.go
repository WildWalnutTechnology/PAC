//go:build linux

package x11screen

import (
	"fmt"

	"github.com/jezek/xgb/xproto"
	"github.com/jezek/xgb/xtest"

	"github.com/wuzihuang/pac/pac-node/internal/screen"
)

// The session's input events carry macOS virtual key codes (remotescreen/input.go maps the
// controller's KeyboardEvent.code to them). This table takes them to X keysyms. Command maps to
// Control: on the Linux Agent 电脑, ⌘C from a Mac copies, as people expect.
var macKeysyms = map[int]xproto.Keysym{
	0: 'a', 11: 'b', 8: 'c', 2: 'd', 14: 'e', 3: 'f', 5: 'g', 4: 'h', 34: 'i', 38: 'j', 40: 'k', 37: 'l', 46: 'm',
	45: 'n', 31: 'o', 35: 'p', 12: 'q', 15: 'r', 1: 's', 17: 't', 32: 'u', 9: 'v', 13: 'w', 7: 'x', 16: 'y', 6: 'z',
	29: '0', 18: '1', 19: '2', 20: '3', 21: '4', 23: '5', 22: '6', 26: '7', 28: '8', 25: '9',
	27: '-', 24: '=', 33: '[', 30: ']', 42: '\\', 41: ';', 39: '\'', 50: '`', 43: ',', 47: '.', 44: '/', 10: '<',
	36: 0xff0d, 48: 0xff09, 49: ' ', 51: 0xff08, 53: 0xff1b, 117: 0xffff, 114: 0xff63,
	115: 0xff50, 119: 0xff57, 116: 0xff55, 121: 0xff56, 123: 0xff51, 124: 0xff53, 125: 0xff54, 126: 0xff52,
	56: 0xffe1, 60: 0xffe2, 59: 0xffe3, 62: 0xffe4, 55: 0xffe3, 54: 0xffe4, 58: 0xffe9, 61: 0xffea, 57: 0xffe5,
	122: 0xffbe, 120: 0xffbf, 99: 0xffc0, 118: 0xffc1, 96: 0xffc2, 97: 0xffc3, 98: 0xffc4, 100: 0xffc5,
	101: 0xffc6, 109: 0xffc7, 103: 0xffc8, 111: 0xffc9, 105: 0xffca, 107: 0xffcb, 113: 0xffcc, 106: 0xffcd,
	64: 0xffce, 79: 0xffcf, 80: 0xffd0, 90: 0xffd1,
	82: 0xffb0, 83: 0xffb1, 84: 0xffb2, 85: 0xffb3, 86: 0xffb4, 87: 0xffb5, 88: 0xffb6, 89: 0xffb7, 91: 0xffb8, 92: 0xffb9,
	65: 0xffae, 67: 0xffaa, 69: 0xffab, 78: 0xffad, 75: 0xffaf, 76: 0xff8d, 81: 0xffbd, 71: 0xff7f,
}

// loadKeyboard reads the keycode of every keysym on the current keyboard map.
func (d *Desktop) loadKeyboard() error {
	setup := xproto.Setup(d.conn)
	first, count := setup.MinKeycode, byte(setup.MaxKeycode-setup.MinKeycode+1)
	m, err := xproto.GetKeyboardMapping(d.conn, first, count).Reply()
	if err != nil {
		return err
	}
	keys := map[xproto.Keysym]xproto.Keycode{}
	per := int(m.KeysymsPerKeycode)
	// Column 0 (the unshifted keysym) of every key first, then column 1: a key whose plain symbol
	// is "<" wins over comma, whose shifted symbol is "<" on a US map.
	for col := 0; col < min(per, 2); col++ {
		for k := 0; k < int(count); k++ {
			sym := m.Keysyms[k*per+col]
			if sym == 0 {
				continue
			}
			if _, seen := keys[sym]; !seen {
				keys[sym] = xproto.Keycode(int(first) + k)
			}
		}
	}
	d.mu.Lock()
	d.keys = keys
	d.mu.Unlock()
	return nil
}

func (d *Desktop) keycode(mac int) (xproto.Keycode, error) {
	sym, ok := macKeysyms[mac]
	if !ok {
		return 0, errNoKey
	}
	d.mu.Lock()
	code, ok := d.keys[sym]
	d.mu.Unlock()
	if !ok {
		return 0, errNoKey
	}
	return code, nil
}

func (d *Desktop) fake(typ, detail byte, x, y int) error {
	return xtest.FakeInputChecked(d.conn, typ, detail, 0, d.root, int16(x), int16(y), 0).Check()
}

var buttons = map[string]byte{"left": 1, "middle": 2, "right": 3}

// Post sends one input event. X and Y are pixels (the display's points are pixels here).
func (d *Desktop) Post(e screen.Event) error {
	x, y := int(e.X+0.5), int(e.Y+0.5)
	switch e.Kind {
	case "mouse_move", "mouse_drag":
		return d.fake(xproto.MotionNotify, 0, x, y)
	case "mouse_down", "mouse_up":
		b, ok := buttons[e.Button]
		if !ok {
			return fmt.Errorf("unknown mouse button %q", e.Button)
		}
		if err := d.fake(xproto.MotionNotify, 0, x, y); err != nil {
			return err
		}
		typ := byte(xproto.ButtonPress)
		if e.Kind == "mouse_up" {
			typ = xproto.ButtonRelease
		}
		return d.fake(typ, b, x, y)
	case "scroll":
		// One wheel click per line: 4/5 vertical (DY > 0 is up), 6/7 horizontal.
		click := func(b byte, n int) error {
			for ; n > 0; n-- {
				if err := d.fake(xproto.ButtonPress, b, x, y); err != nil {
					return err
				}
				if err := d.fake(xproto.ButtonRelease, b, x, y); err != nil {
					return err
				}
			}
			return nil
		}
		if e.DY > 0 {
			if err := click(4, e.DY); err != nil {
				return err
			}
		} else if err := click(5, -e.DY); err != nil {
			return err
		}
		if e.DX > 0 {
			return click(6, e.DX)
		}
		return click(7, -e.DX)
	case "key_down", "key_up":
		code, err := d.keycode(e.Code)
		if err == errNoKey {
			return nil // a key this keyboard map does not have
		}
		if err != nil {
			return err
		}
		typ := byte(xproto.KeyPress)
		if e.Kind == "key_up" {
			typ = xproto.KeyRelease
		}
		return d.fake(typ, byte(code), 0, 0)
	case "wait":
		return nil
	}
	return fmt.Errorf("unsupported input %q", e.Kind)
}
