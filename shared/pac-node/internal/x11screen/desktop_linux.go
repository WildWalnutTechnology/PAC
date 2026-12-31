//go:build linux

// Package x11screen streams an X11 desktop (the Agent 电脑 on the cloud computer) over screen
// protocol 2: XShm captures driven by XDamage, in-process H.264 (x264), input through XTEST and
// the cursor shape through XFixes so the controller draws its own pointer.
package x11screen

import (
	"bytes"
	"errors"
	"fmt"
	"hash/fnv"
	"image"
	"image/color"
	"image/png"
	"sync"
	"sync/atomic"
	"unsafe"

	"github.com/jezek/xgb"
	"github.com/jezek/xgb/damage"
	"github.com/jezek/xgb/shm"
	"github.com/jezek/xgb/xfixes"
	"github.com/jezek/xgb/xproto"
	"github.com/jezek/xgb/xtest"
	"golang.org/x/sys/unix"

	"github.com/wuzihuang/pac/pac-node/internal/screen"
)

// Desktop is one X display.
type Desktop struct {
	name   string
	conn   *xgb.Conn
	root   xproto.Window
	damage damage.Damage

	mu      sync.Mutex // the shared memory segment and keyboard map
	seg     shm.Seg
	shmID   int
	buf     []byte
	segSize int
	keys    map[xproto.Keysym]xproto.Keycode

	// Changed is signalled (without blocking) whenever the screen content changes.
	Changed chan struct{}
	// clipboardChanges counts CLIPBOARD owner changes (XFixes selection events).
	clipboardChanges atomic.Int64
	clipboardAtom    xproto.Atom
	closed           atomic.Bool
}

// Open connects to an X display such as ":1".
func Open(name string) (*Desktop, error) {
	conn, err := xgb.NewConnDisplay(name)
	if err != nil {
		return nil, fmt.Errorf("cannot open X display %s: %w", name, err)
	}
	d := &Desktop{name: name, conn: conn, root: xproto.Setup(conn).DefaultScreen(conn).Root, Changed: make(chan struct{}, 1)}
	fail := func(err error) (*Desktop, error) {
		conn.Close()
		return nil, err
	}
	scr := xproto.Setup(conn).DefaultScreen(conn)
	if scr.RootDepth != 24 && scr.RootDepth != 32 {
		return fail(fmt.Errorf("X display %s has depth %d; 24 is needed", name, scr.RootDepth))
	}
	for _, init := range []struct {
		name string
		fn   func(*xgb.Conn) error
	}{{"MIT-SHM", shm.Init}, {"XTEST", xtest.Init}, {"XFIXES", xfixes.Init}, {"DAMAGE", damage.Init}} {
		if err := init.fn(conn); err != nil {
			return fail(fmt.Errorf("X display %s lacks the %s extension: %w", name, init.name, err))
		}
	}
	if _, err := xfixes.QueryVersion(conn, 5, 0).Reply(); err != nil {
		return fail(err)
	}
	if _, err := damage.QueryVersion(conn, 1, 1).Reply(); err != nil {
		return fail(err)
	}
	if d.damage, err = damage.NewDamageId(conn); err != nil {
		return fail(err)
	}
	if err := damage.CreateChecked(conn, d.damage, xproto.Drawable(d.root), damage.ReportLevelNonEmpty).Check(); err != nil {
		return fail(err)
	}
	if err := xfixes.SelectCursorInputChecked(conn, d.root, xfixes.CursorNotifyMaskDisplayCursor).Check(); err != nil {
		return fail(err)
	}
	if atom, err := xproto.InternAtom(conn, false, uint16(len("CLIPBOARD")), "CLIPBOARD").Reply(); err == nil {
		d.clipboardAtom = atom.Atom
		_ = xfixes.SelectSelectionInputChecked(conn, d.root, atom.Atom, xfixes.SelectionEventMaskSetSelectionOwner).Check()
	}
	if err := d.loadKeyboard(); err != nil {
		return fail(err)
	}
	go d.events()
	return d, nil
}

// events turns X events into signals: damage → Changed, a new clipboard owner → a count.
func (d *Desktop) events() {
	for {
		ev, err := d.conn.WaitForEvent()
		if ev == nil && err == nil {
			return // connection closed
		}
		switch e := ev.(type) {
		case damage.NotifyEvent:
			_ = e
			select {
			case d.Changed <- struct{}{}:
			default:
			}
		case xfixes.SelectionNotifyEvent:
			if e.Selection == d.clipboardAtom {
				d.clipboardChanges.Add(1)
			}
		case xproto.MappingNotifyEvent:
			_ = d.loadKeyboard()
		}
	}
}

// Close releases the connection and the shared memory.
func (d *Desktop) Close() {
	if d.closed.Swap(true) {
		return
	}
	d.mu.Lock()
	d.detach()
	d.mu.Unlock()
	d.conn.Close()
}

// Size is the screen's current size in pixels (it changes with RandR).
func (d *Desktop) Size() (int, int, error) {
	g, err := xproto.GetGeometry(d.conn, xproto.Drawable(d.root)).Reply()
	if err != nil {
		return 0, 0, err
	}
	return int(g.Width), int(g.Height), nil
}

// Displays is the one display of an X screen, in the shape the session expects (points = pixels).
func (d *Desktop) Displays() ([]screen.Display, error) {
	w, h, err := d.Size()
	if err != nil {
		return nil, err
	}
	return []screen.Display{{Index: 1, ID: 1, Main: true, Width: float64(w), Height: float64(h), PixelWidth: w, PixelHeight: h, Scale: 1}}, nil
}

func (d *Desktop) detach() {
	if d.buf == nil {
		return
	}
	_ = shm.Detach(d.conn, d.seg)
	_ = unix.SysvShmDetach(d.buf)
	d.buf = nil
}

// ensureSegment makes the shared memory segment hold size bytes.
func (d *Desktop) ensureSegment(size int) error {
	if d.buf != nil && d.segSize >= size {
		return nil
	}
	d.detach()
	id, err := unix.SysvShmGet(unix.IPC_PRIVATE, size, unix.IPC_CREAT|0o600)
	if err != nil {
		return fmt.Errorf("shared memory: %w", err)
	}
	buf, err := unix.SysvShmAttach(id, 0, 0)
	if err != nil {
		_, _ = unix.SysvShmCtl(id, unix.IPC_RMID, nil)
		return fmt.Errorf("shared memory: %w", err)
	}
	seg, err := shm.NewSegId(d.conn)
	if err == nil {
		err = shm.AttachChecked(d.conn, seg, uint32(id), false).Check()
	}
	// Removed now: the kernel frees it once both this process and the X server detach.
	_, _ = unix.SysvShmCtl(id, unix.IPC_RMID, nil)
	if err != nil {
		_ = unix.SysvShmDetach(buf)
		return fmt.Errorf("the X server cannot attach shared memory: %w", err)
	}
	d.seg, d.shmID, d.buf, d.segSize = seg, id, buf, size
	return nil
}

// Frame is one captured picture: BGRX, Stride bytes per row, valid until the next Capture.
type Frame struct {
	Pixels        []byte
	Width, Height int
	Stride        int
}

// Capture copies the whole screen into shared memory and re-arms the damage notification.
func (d *Desktop) Capture() (Frame, error) {
	w, h, err := d.Size()
	if err != nil {
		return Frame{}, err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	size := w * h * 4
	if err := d.ensureSegment(size); err != nil {
		return Frame{}, err
	}
	// Re-arm before the copy: a change during the copy notifies again.
	damage.Subtract(d.conn, d.damage, xfixes.Region(0), xfixes.Region(0))
	if _, err := shm.GetImage(d.conn, xproto.Drawable(d.root), 0, 0, uint16(w), uint16(h), 0xffffffff,
		xproto.ImageFormatZPixmap, d.seg, 0).Reply(); err != nil {
		return Frame{}, err
	}
	return Frame{Pixels: d.buf[:size], Width: w, Height: h, Stride: w * 4}, nil
}

// pointer is the current pointer position on the root window.
func (d *Desktop) pointer() (int, int, error) {
	p, err := xproto.QueryPointer(d.conn, d.root).Reply()
	if err != nil {
		return 0, 0, err
	}
	return int(p.RootX), int(p.RootY), nil
}

// DrawCursor blends the current cursor into a captured frame (view mode: the picture shows the
// pointer; in control mode the controller draws its own from Cursor()).
func (d *Desktop) DrawCursor(f Frame) {
	c, err := xfixes.GetCursorImage(d.conn).Reply()
	if err != nil || c.Width == 0 || c.Height == 0 {
		return
	}
	x0, y0 := int(c.X)-int(c.Xhot), int(c.Y)-int(c.Yhot)
	for cy := 0; cy < int(c.Height); cy++ {
		y := y0 + cy
		if y < 0 || y >= f.Height {
			continue
		}
		for cx := 0; cx < int(c.Width); cx++ {
			x := x0 + cx
			if x < 0 || x >= f.Width {
				continue
			}
			argb := c.CursorImage[cy*int(c.Width)+cx]
			a := argb >> 24
			if a == 0 {
				continue
			}
			o := y*f.Stride + x*4
			// Premultiplied ARGB over BGRX.
			for k, shift := range [3]uint{0, 8, 16} {
				src := (argb >> shift) & 0xff
				f.Pixels[o+k] = byte(src + uint32(f.Pixels[o+k])*(255-a)/255)
			}
		}
	}
}

// Cursor is the session's cursor source: the X cursor shape as PNG.
type Cursor struct{ d *Desktop }

func (d *Desktop) Cursor() screen.CursorSource { return Cursor{d} }

func (c Cursor) Current(last uint64) (screen.CursorShape, error) {
	r, err := xfixes.GetCursorImage(c.d.conn).Reply()
	if err != nil {
		return screen.CursorShape{}, err
	}
	h := fnv.New64a()
	var head [8]byte
	head[0], head[1] = byte(r.Width), byte(r.Width>>8)
	head[2], head[3] = byte(r.Height), byte(r.Height>>8)
	head[4], head[5] = byte(r.Xhot), byte(r.Xhot>>8)
	head[6], head[7] = byte(r.Yhot), byte(r.Yhot>>8)
	h.Write(head[:])
	if len(r.CursorImage) > 0 {
		h.Write(unsafe.Slice((*byte)(unsafe.Pointer(&r.CursorImage[0])), len(r.CursorImage)*4))
	}
	shape := screen.CursorShape{ID: h.Sum64(), Width: float64(r.Width), Height: float64(r.Height), HotX: float64(r.Xhot), HotY: float64(r.Yhot)}
	if shape.ID == last || r.Width == 0 || r.Height == 0 {
		return shape, nil
	}
	img := image.NewNRGBA(image.Rect(0, 0, int(r.Width), int(r.Height)))
	for k, argb := range r.CursorImage[:int(r.Width)*int(r.Height)] {
		a := argb >> 24
		px := color.NRGBA{A: uint8(a)}
		if a > 0 { // un-premultiply
			px.R = uint8(min(255, ((argb>>16)&0xff)*255/a))
			px.G = uint8(min(255, ((argb>>8)&0xff)*255/a))
			px.B = uint8(min(255, (argb&0xff)*255/a))
		}
		img.Pix[k*4], img.Pix[k*4+1], img.Pix[k*4+2], img.Pix[k*4+3] = px.R, px.G, px.B, px.A
	}
	var out bytes.Buffer
	if err := png.Encode(&out, img); err != nil {
		return screen.CursorShape{}, err
	}
	shape.PNG = out.Bytes()
	return shape, nil
}

// errNoKey: the key has no keycode on this keyboard map (the input is skipped).
var errNoKey = errors.New("no keycode for this key")
