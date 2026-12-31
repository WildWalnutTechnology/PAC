package screen

import (
	"errors"
	"fmt"
	"runtime"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	ole32             = windows.NewLazySystemDLL("ole32.dll")
	coInitializeEx    = ole32.NewProc("CoInitializeEx")
	coUninitialize    = ole32.NewProc("CoUninitialize")
	coTaskMemFree     = ole32.NewProc("CoTaskMemFree")
	createDXGIFactory = windows.NewLazySystemDLL("dxgi.dll").NewProc("CreateDXGIFactory1")
	d3d11CreateDevice = windows.NewLazySystemDLL("d3d11.dll").NewProc("D3D11CreateDevice")

	mfplat                = windows.NewLazySystemDLL("mfplat.dll")
	mfStartup             = mfplat.NewProc("MFStartup")
	mfShutdown            = mfplat.NewProc("MFShutdown")
	mfCreateMediaType     = mfplat.NewProc("MFCreateMediaType")
	mfCreateAttributes    = mfplat.NewProc("MFCreateAttributes")
	mfCreateDXGIManager   = mfplat.NewProc("MFCreateDXGIDeviceManager")
	mfCreateAllocator     = mfplat.NewProc("MFCreateVideoSampleAllocatorEx")
	mfEnumerateTransforms = mfplat.NewProc("MFTEnum2")
)

// comObject 是一个 COM 接口指针，开头是虚函数表的地址。持有者用完必须 release 一次。
type comObject struct{ table *[128]uintptr }

// call 按序号（gpu_win32.go）调用接口的方法，回 HRESULT 或方法自己的返回值。
//
// 参数里写成 uintptr(unsafe.Pointer(&x)) 的 Go 内存在调用期间不会移动或回收，和 LazyProc.Call 一样。
//
//go:uintptrescapes
func (o *comObject) call(method uintptr, args ...uintptr) uintptr {
	all := make([]uintptr, 1, 8)
	all[0] = uintptr(unsafe.Pointer(o))
	r, _, _ := syscall.SyscallN(o.table[method], append(all, args...)...)
	return r
}

func (o *comObject) ptr() uintptr { return uintptr(unsafe.Pointer(o)) }

func (o *comObject) release() {
	if o != nil {
		o.call(vtRelease)
	}
}

// drop 释放并清空，可以重复调用。
func drop(objects ...**comObject) {
	for _, o := range objects {
		(*o).release()
		*o = nil
	}
}

func (o *comObject) query(iid *winGUID) (*comObject, error) {
	var out *comObject
	if err := comError(fmt.Sprintf("QueryInterface %08x", iid.d1), o.call(vtQueryInterface, uintptr(unsafe.Pointer(iid)), uintptr(unsafe.Pointer(&out)))); err != nil {
		return nil, err
	}
	return out, nil
}

// comError 把失败的 HRESULT（最高位为 1）写成错误，成功时为 nil。errors.As 能取出 winResult。
func comError(what string, hr uintptr) error {
	if int32(hr) >= 0 {
		return nil
	}
	return fmt.Errorf("%s: %w", what, winResult(uint32(hr)))
}

func resultOf(err error) winResult {
	var r winResult
	errors.As(err, &r)
	return r
}

// enterCOM 把 goroutine 固定在线程上并进入多线程套间。D3D11 和硬件 MFT 都不要求单线程套间。
func enterCOM() (func(), error) {
	runtime.LockOSThread()
	hr, _, _ := coInitializeEx.Call(0, coInitMultithreaded)
	if err := comError("CoInitializeEx", hr); err != nil {
		runtime.UnlockOSThread()
		return nil, err
	}
	return func() {
		coUninitialize.Call()
		runtime.UnlockOSThread()
	}, nil
}
