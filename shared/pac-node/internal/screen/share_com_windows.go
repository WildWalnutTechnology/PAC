//go:build windows && (amd64 || arm64)

package screen

import (
	"fmt"
	"runtime"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Native 64-bit COM calls keep the Windows node cgo-free. Constants in the
// codecs refer to documented vtable slots, including the IUnknown prefix.
type winCOM struct{ vtable *uintptr }
type winHRESULT uint32

func (h winHRESULT) Error() string { return fmt.Sprintf("HRESULT %#08x", uint32(h)) }
func winCheck(hr uintptr) error {
	if int32(hr) < 0 {
		return winHRESULT(hr)
	}
	return nil
}
func winIID(id string) windows.GUID {
	g, err := windows.GUIDFromString("{" + id + "}")
	if err != nil {
		panic("invalid Windows SDK constant")
	}
	return g
}

const winQueryInterface = 0

//go:uintptrescapes
func (o *winCOM) call(which int, args ...uintptr) error {
	proc := *(*uintptr)(unsafe.Add(unsafe.Pointer(o.vtable), uintptr(which)*unsafe.Sizeof(uintptr(0))))
	hr, _, _ := syscall.SyscallN(proc, append([]uintptr{uintptr(unsafe.Pointer(o))}, args...)...)
	runtime.KeepAlive(o)
	return winCheck(hr)
}

func (o *winCOM) release() {
	if o != nil {
		_ = o.call(2)
	} // IUnknown::Release returns a count, not HRESULT.
}
