package screen

import (
	"errors"
	"slices"
	"strconv"
	"strings"
)

var errVDD = errors.New("Windows virtual display unavailable")

// vdd list 把驱动序号和 GDI 设备名放在同一块里。只认明确对应的那一台，
// 不把同时插入的物理显示器当成本次请求的虚拟屏。
func vddDevice(list string, index int) string {
	match := false
	for _, line := range strings.Split(list, "\n") {
		line = strings.TrimSpace(line)
		if n, ok := strings.CutPrefix(line, "Index:"); ok {
			match = strings.TrimSpace(n) == strconv.Itoa(index)
		} else if name, ok := strings.CutPrefix(line, "- Device:"); match && ok {
			name = strings.TrimSpace(name)
			if suffix, ok := strings.CutPrefix(name, `\\.\DISPLAY`); ok {
				if n, err := strconv.ParseUint(suffix, 10, 32); err == nil && n > 0 {
					return name
				}
			}
		}
	}
	return ""
}

func vddNewDisplay(before, after []Display, device string, name func(uint32) string) (Display, bool) {
	if device == "" || len(after) != len(before)+1 {
		return Display{}, false
	}
	for _, d := range before {
		if !slices.ContainsFunc(after, func(other Display) bool { return d.ID == other.ID }) {
			return Display{}, false
		}
	}
	for _, d := range after {
		if d.ID != 0 && !slices.ContainsFunc(before, func(old Display) bool { return old.ID == d.ID }) && name(d.ID) == device {
			return d, true
		}
	}
	return Display{}, false
}

// 显示器排序会改变编号，但不能改变机主已经同意共享的屏幕或它的范围。
func includesMonitor(approved []Display, d Display) bool {
	return slices.ContainsFunc(approved, func(old Display) bool {
		old.Index = d.Index
		return old == d
	})
}
