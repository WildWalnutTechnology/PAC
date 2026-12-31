package screen

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Parsec VDD 的已安装控制程序。只执行 Program Files 下的绝对路径，不接受协议
// 传来的程序名、驱动序号或分辨率字符串。没有驱动或驱动未就绪时不提供这项能力。
type windowsVirtualDisplays struct {
	mu      sync.Mutex
	program string
	share   *WindowsShare
	slots   []vddDisplay
	closed  bool
}

type vddDisplay struct {
	id    uint32
	index int
	name  string
}

func NewVirtualDisplays() VirtualDisplays {
	root, err := windows.KnownFolderPath(windows.FOLDERID_ProgramFiles, 0)
	if err != nil {
		return nil
	}
	root, err = filepath.EvalSymlinks(root)
	if err != nil {
		return nil
	}
	found, _ := exec.LookPath("vdd.exe")
	for _, path := range []string{found, filepath.Join(root, "ParsecVDD", "vdd.exe"), filepath.Join(root, "Parsec Virtual Display Driver", "vdd.exe"), filepath.Join(root, "Virtual Display Driver", "vdd.exe")} {
		if !filepath.IsAbs(path) {
			continue
		}
		real, err := filepath.EvalSymlinks(path)
		if err != nil || !strings.EqualFold(filepath.Base(real), "vdd.exe") {
			continue
		}
		rel, err := filepath.Rel(root, real)
		if err != nil || !filepath.IsLocal(rel) {
			continue
		}
		if st, err := os.Stat(real); err != nil || !st.Mode().IsRegular() {
			continue
		}
		v := &windowsVirtualDisplays{program: real}
		if status, code := v.run("version"); code == 0 && strings.Contains(status, "Parsec Virtual Display Adapter") {
			return v
		}
	}
	return nil
}

func (s *WindowsShare) AttachVirtualDisplays(virtual VirtualDisplays) {
	if v, ok := virtual.(*windowsVirtualDisplays); ok {
		v.share = s
	}
}

func (v *windowsVirtualDisplays) run(args ...string) (string, int) {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, v.program, args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	cmd.Dir = filepath.Dir(v.program)
	out, _ := cmd.Output()
	if ctx.Err() != nil || cmd.ProcessState == nil {
		return "", -1
	}
	return string(out), cmd.ProcessState.ExitCode()
}

func monitorDevice(id uint32) string {
	var info struct {
		size          uint32
		monitor, work windows.Rect
		flags         uint32
		name          [32]uint16
	}
	info.size = uint32(unsafe.Sizeof(info))
	if ok, _, _ := getMonitorInfo.Call(uintptr(int32(id)), uintptr(unsafe.Pointer(&info))); ok == 0 {
		return ""
	}
	return windows.UTF16ToString(info.name[:])
}

func (v *windowsVirtualDisplays) device(index int) string {
	list, count := v.run("list")
	if count < 1 || count > 16 {
		return ""
	}
	return vddDevice(list, index)
}

func (v *windowsVirtualDisplays) Add(width, height int, _ float64) (uint32, error) {
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.closed || v.share == nil || len(v.slots) >= MaxVirtualDisplays || v.share.control() != nil {
		return 0, errVDD
	}
	before, err := Displays()
	if err != nil || len(before) >= MaxTotalDisplays {
		return 0, errVDD
	}
	out, index := v.run("add")
	if index < 0 || index > 15 || !strings.Contains(out, fmt.Sprintf("index %d.", index)) {
		return 0, errVDD
	}
	arg := strconv.Itoa(index)
	committed := false
	defer func() {
		if !committed {
			v.run("remove", arg)
		}
	}()
	deadline := time.Now().Add(4 * time.Second)
	for {
		device := v.device(index)
		if device != "" {
			if _, code := v.run("set", arg, fmt.Sprintf("%dx%d", width, height)); code != 0 {
				return 0, errVDD
			}
			for {
				after, err := Displays()
				if err == nil {
					d, ok := vddNewDisplay(before, after, device, monitorDevice)
					if ok && d.PixelWidth == width && d.PixelHeight == height && v.share.control() == nil {
						v.slots = append(v.slots, vddDisplay{d.ID, index, device})
						next := append(slices.Clone(v.share.allowedDisplays()), d)
						v.share.expanded.Store(&next)
						committed = true
						return d.ID, nil
					}
				}
				if time.Now().After(deadline) {
					return 0, errVDD
				}
				time.Sleep(50 * time.Millisecond)
			}
		}
		if time.Now().After(deadline) {
			return 0, errVDD
		}
		time.Sleep(100 * time.Millisecond)
	}
}

func (v *windowsVirtualDisplays) Remove(id uint32) error {
	v.mu.Lock()
	defer v.mu.Unlock()
	i := slices.IndexFunc(v.slots, func(item vddDisplay) bool { return item.id == id })
	if i < 0 {
		return errVDD
	}
	return v.remove(i)
}

func (v *windowsVirtualDisplays) remove(i int) error {
	slot := v.slots[i]
	if v.device(slot.index) != slot.name {
		return errVDD
	}
	if _, code := v.run("remove", strconv.Itoa(slot.index)); code != 0 {
		return errVDD
	}
	v.slots = slices.Delete(v.slots, i, i+1)
	next := slices.DeleteFunc(slices.Clone(v.share.allowedDisplays()), func(d Display) bool { return d.ID == slot.id })
	v.share.expanded.Store(&next)
	deadline := time.Now().Add(2 * time.Second)
	for monitorDevice(slot.id) == slot.name && time.Now().Before(deadline) {
		time.Sleep(50 * time.Millisecond)
	}
	return nil
}

func (v *windowsVirtualDisplays) Close() {
	v.mu.Lock()
	defer v.mu.Unlock()
	v.closed = true
	for i := len(v.slots) - 1; i >= 0; i-- {
		_ = v.remove(i)
	}
}
