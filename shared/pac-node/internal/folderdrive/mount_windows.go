package folderdrive

import (
	"context"
	"net/url"
	"runtime"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

var (
	mpr              = windows.NewLazySystemDLL("mpr.dll")
	addConnection    = mpr.NewProc("WNetAddConnection2W")
	getConnection    = mpr.NewProc("WNetGetConnectionW")
	cancelConnection = mpr.NewProc("WNetCancelConnection2W")
)

// NETRESOURCEW from winnetwk.h.
type netResource struct {
	scope, kind, display, usage      uint32
	local, remote, comment, provider *uint16
}

func SystemMount() Mount {
	// Do not install, enable or reconfigure the Windows WebDAV redirector.
	key, err := registry.OpenKey(registry.LOCAL_MACHINE, `SYSTEM\CurrentControlSet\Services\WebClient`, registry.QUERY_VALUE)
	if err != nil {
		return nil
	}
	defer key.Close()
	if start, _, err := key.GetIntegerValue("Start"); err != nil || start == 4 {
		return nil
	}
	if addConnection.Find() != nil || getConnection.Find() != nil || cancelConnection.Find() != nil {
		return nil
	}
	return mountWindows
}

func mountWindows(ctx context.Context, endpoint string) (string, func(), error) {
	u, err := url.Parse(endpoint)
	if err != nil || u.Hostname() != "127.0.0.1" || u.Port() == "" {
		return "", nil, ErrDenied
	}
	remote := `\\127.0.0.1@` + u.Port() + `\DavWWWRoot\` + strings.Trim(u.Path, "/")
	drives, err := windows.GetLogicalDrives()
	if err != nil {
		return "", nil, ErrDenied
	}
	letter := ""
	for i := 25; i >= 3; i-- {
		if drives&(1<<i) == 0 {
			letter = string(rune('A'+i)) + ":"
			break
		}
	}
	if letter == "" {
		return "", nil, ErrDenied
	}
	local, _ := windows.UTF16PtrFromString(letter)
	network, _ := windows.UTF16PtrFromString(remote)
	nr := netResource{kind: 1, local: local, remote: network}
	remove := func() {
		var name [1024]uint16
		n := uint32(len(name))
		status, _, _ := getConnection.Call(uintptr(unsafe.Pointer(local)), uintptr(unsafe.Pointer(&name[0])), uintptr(unsafe.Pointer(&n)))
		// Never disconnect a drive that another program remapped in the meantime.
		if status == 0 && strings.EqualFold(strings.TrimRight(windows.UTF16ToString(name[:]), "\\"), remote) {
			cancelConnection.Call(uintptr(unsafe.Pointer(local)), 0, 1)
		}
	}
	result := make(chan bool)
	go func() {
		status, _, _ := addConnection.Call(uintptr(unsafe.Pointer(&nr)), 0, 0, 4) // CONNECT_TEMPORARY, no UI
		runtime.KeepAlive(nr)
		select {
		case result <- status == 0:
		case <-ctx.Done():
			if status == 0 {
				remove()
			}
		}
	}()
	select {
	case ok := <-result:
		if ok {
			return letter, remove, nil
		}
	case <-ctx.Done():
	}
	return "", nil, ErrDenied
}
