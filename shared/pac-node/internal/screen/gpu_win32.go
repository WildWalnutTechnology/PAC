package screen

import (
	"fmt"
	"unsafe"
)

// Windows 硬件采集和编码用到的 COM 定义。pac-node 不带 cgo，接口按虚函数表的序号调用，
// 所以 GUID、序号和结构布局都集中在这里。来源是 Windows SDK 10.0.28000 的头文件
// （每组前面标了文件名），gpu_win32_test.go 核对结构的大小和偏移。没有平台依赖，Linux 上也能测。

// winGUID 和 GUID 的内存布局相同。
type winGUID struct {
	d1     uint32
	d2, d3 uint16
	d4     [8]byte
}

// 接口 ID。
var (
	// dxgi.h、dxgi1_2.h
	iidDXGIFactory1 = winGUID{0x770aae78, 0xf26f, 0x4dba, [8]byte{0xa8, 0x29, 0x25, 0x3c, 0x83, 0xd1, 0xb3, 0x87}}
	iidDXGIOutput1  = winGUID{0x00cddea8, 0x939b, 0x4b83, [8]byte{0xa3, 0x40, 0xa6, 0x85, 0x22, 0x66, 0x66, 0xcc}}
	iidDXGISurface1 = winGUID{0x4ae63092, 0x6327, 0x4c1b, [8]byte{0x80, 0xae, 0xbf, 0xe1, 0x2e, 0xa3, 0x2b, 0x86}}
	// d3d11.h、d3d11_1.h、d3d11_4.h
	iidD3D11Texture2D     = winGUID{0x6f15aaf2, 0xd208, 0x4e89, [8]byte{0x9a, 0xb4, 0x48, 0x95, 0x35, 0xd3, 0x4f, 0x9c}}
	iidD3D11Multithread   = winGUID{0x9b7e4e00, 0x342c, 0x4106, [8]byte{0xa1, 0x9f, 0x4f, 0x27, 0x04, 0xf6, 0x89, 0xf0}}
	iidD3D11VideoDevice   = winGUID{0x10ec4d5b, 0x975a, 0x4689, [8]byte{0xb9, 0xe4, 0xd0, 0xaa, 0xc3, 0x0f, 0xe3, 0x33}}
	iidD3D11VideoContext1 = winGUID{0xa7f026da, 0xa5f8, 0x4487, [8]byte{0xa5, 0x64, 0x15, 0xe3, 0x43, 0x57, 0x65, 0x1e}}
	// mftransform.h、mfobjects.h、mfidl.h、strmif.h
	iidMFTransform           = winGUID{0xbf94c121, 0x5b05, 0x4e6f, [8]byte{0x80, 0x00, 0xba, 0x59, 0x89, 0x61, 0x41, 0x4d}}
	iidMFMediaEventGenerator = winGUID{0x2cd0bd52, 0xbcd5, 0x4b89, [8]byte{0xb6, 0x2c, 0xea, 0xdc, 0x0c, 0x03, 0x1e, 0x7d}}
	iidMFDXGIBuffer          = winGUID{0xe7174cfa, 0x1c9e, 0x48b1, [8]byte{0x88, 0x66, 0x62, 0x62, 0x26, 0xbf, 0xc2, 0x58}}
	iidMFSampleAllocatorEx   = winGUID{0x545b3a48, 0x3283, 0x4f62, [8]byte{0x86, 0x6f, 0xa6, 0x2d, 0x8f, 0x59, 0x8f, 0x9f}}
	iidCodecAPI              = winGUID{0x901db4c7, 0x31ce, 0x41a2, [8]byte{0x85, 0xdc, 0x8f, 0xa0, 0xbf, 0x41, 0xb8, 0xda}}
)

// Media Foundation 的类别、格式和属性（mfapi.h、mftransform.h）。
var (
	mftCategoryVideoEncoder = winGUID{0xf79eac7d, 0xe545, 0x4387, [8]byte{0xbd, 0xee, 0xd6, 0x47, 0xd7, 0xbd, 0xe4, 0x2a}}
	mfMediaTypeVideo        = winGUID{0x73646976, 0x0000, 0x0010, [8]byte{0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71}}
	mfVideoFormatH264       = winGUID{0x34363248, 0x0000, 0x0010, [8]byte{0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71}} // FCC('H264')
	mfVideoFormatHEVC       = winGUID{0x43564548, 0x0000, 0x0010, [8]byte{0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71}} // FCC('HEVC')
	mfVideoFormatAV1        = winGUID{0x31305641, 0x0000, 0x0010, [8]byte{0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71}} // FCC('AV01')
	mfVideoFormatNV12       = winGUID{0x3231564e, 0x0000, 0x0010, [8]byte{0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71}} // FCC('NV12')

	mfMTMajorType      = winGUID{0x48eba18e, 0xf8c9, 0x4687, [8]byte{0xbf, 0x11, 0x0a, 0x74, 0xc9, 0xf9, 0x6a, 0x8f}}
	mfMTSubtype        = winGUID{0xf7e34c9a, 0x42e8, 0x4714, [8]byte{0xb7, 0x4b, 0xcb, 0x29, 0xd7, 0x2c, 0x35, 0xe5}}
	mfMTAvgBitrate     = winGUID{0x20332624, 0xfb0d, 0x4d9e, [8]byte{0xbd, 0x0d, 0xcb, 0xf6, 0x78, 0x6c, 0x10, 0x2e}}
	mfMTFrameSize      = winGUID{0x1652c33d, 0xd6b2, 0x4012, [8]byte{0xb8, 0x34, 0x72, 0x03, 0x08, 0x49, 0xa3, 0x7d}}
	mfMTFrameRate      = winGUID{0xc459a2e8, 0x3d2c, 0x4e44, [8]byte{0xb1, 0x32, 0xfe, 0xe5, 0x15, 0x6c, 0x7b, 0xb0}}
	mfMTPixelAspect    = winGUID{0xc6376a1e, 0x8d0a, 0x4027, [8]byte{0xbe, 0x45, 0x6d, 0x9a, 0x0a, 0xd3, 0x9b, 0xb6}}
	mfMTInterlaceMode  = winGUID{0xe2724bb8, 0xe676, 0x4806, [8]byte{0xb4, 0xb2, 0xa8, 0xd6, 0xef, 0xb4, 0x4c, 0xcd}}
	mfMTMPEG2Profile   = winGUID{0xad76a80b, 0x2d5c, 0x4e0b, [8]byte{0xb3, 0x75, 0x64, 0xe5, 0x20, 0x13, 0x70, 0x36}}
	mfMTSequenceHeader = winGUID{0x3c036de7, 0x3ad0, 0x4c9e, [8]byte{0x92, 0x16, 0xee, 0x6d, 0x6a, 0xc2, 0x1c, 0xb3}}
	mfMTPrimaries      = winGUID{0xdbfbe4d7, 0x0740, 0x4ee0, [8]byte{0x81, 0x92, 0x85, 0x0a, 0xb0, 0xe2, 0x19, 0x35}}
	mfMTTransfer       = winGUID{0x5fb0fce9, 0xbe5c, 0x4935, [8]byte{0xa8, 0x11, 0xec, 0x83, 0x8f, 0x8e, 0xed, 0x93}}
	mfMTMatrix         = winGUID{0x3e23d450, 0x2c75, 0x4d25, [8]byte{0xa0, 0x0e, 0xb9, 0x16, 0x70, 0xd1, 0x23, 0x27}}
	mfMTNominalRange   = winGUID{0xc21b8ee5, 0xb956, 0x4071, [8]byte{0x8d, 0xaf, 0x32, 0x5e, 0xdf, 0x5c, 0xab, 0x11}}

	mftEnumAdapterLUID     = winGUID{0x1d39518c, 0xe220, 0x4da8, [8]byte{0xa0, 0x7f, 0xba, 0x17, 0x25, 0x52, 0xd6, 0xb1}}
	mfTransformAsync       = winGUID{0xf81a699a, 0x649a, 0x497d, [8]byte{0x8c, 0x73, 0x29, 0xf8, 0xfe, 0xd6, 0xad, 0x7a}}
	mfTransformAsyncUnlock = winGUID{0xe5666d6b, 0x3422, 0x4eb6, [8]byte{0xa4, 0x21, 0xda, 0x7d, 0xb1, 0xf8, 0xe2, 0x07}}
	mfSAD3D11Aware         = winGUID{0x206b4fc8, 0xfcf9, 0x4c51, [8]byte{0xaf, 0xe3, 0x97, 0x64, 0x36, 0x9e, 0x33, 0xa0}}
	mfSAD3D11BindFlags     = winGUID{0xeacf97ad, 0x065c, 0x4408, [8]byte{0xbe, 0xe3, 0xfd, 0xcb, 0xfd, 0x12, 0x8b, 0xe2}}
)

// ICodecAPI 的编码参数（codecapi.h）。
var (
	codecRateControlMode = winGUID{0x1c0608e9, 0x370c, 0x4710, [8]byte{0x8a, 0x58, 0xcb, 0x61, 0x81, 0xc4, 0x24, 0x23}}
	codecMeanBitRate     = winGUID{0xf7222374, 0x2144, 0x4815, [8]byte{0xb5, 0x50, 0xa3, 0x7f, 0x8e, 0x12, 0xee, 0x52}}
	codecBPictureCount   = winGUID{0x8d390aac, 0xdc5c, 0x4200, [8]byte{0xb5, 0x7f, 0x81, 0x4d, 0x04, 0xba, 0xba, 0xb2}}
	codecGOPSize         = winGUID{0x95f31b26, 0x95a4, 0x41aa, [8]byte{0x93, 0x03, 0x24, 0x6a, 0x7f, 0xc6, 0xee, 0xf1}}
	codecLowLatency      = winGUID{0x9c27891a, 0xed7a, 0x40e1, [8]byte{0x88, 0xe8, 0xb2, 0x27, 0x27, 0xa0, 0x24, 0xee}}
	codecForceKeyFrame   = winGUID{0x398c1b98, 0x8353, 0x475a, [8]byte{0x9e, 0xf2, 0x8f, 0x26, 0x5d, 0x26, 0x03, 0x45}}
)

// 虚函数表序号，从 IUnknown 的三个方法数起，按各头文件里 C 版 …Vtbl 的声明顺序。
const (
	vtQueryInterface = 0
	vtRelease        = 2

	// dxgi.h、dxgi1_2.h
	vtFactory1EnumAdapters1     = 12
	vtAdapterEnumOutputs        = 7
	vtAdapter1GetDesc1          = 10
	vtOutputGetDesc             = 7
	vtOutput1DuplicateOutput    = 22
	vtDuplicationGetDesc        = 7
	vtDuplicationAcquire        = 8
	vtDuplicationReleaseFrame   = 14
	vtSurface1GetDC             = 11
	vtSurface1ReleaseDC         = 12
	vtDeviceCreateTexture2D     = 5 // d3d11.h
	vtContextCopyResource       = 47
	vtContextFlush              = 111
	vtTexture2DGetDesc          = 10
	vtMultithreadSetProtected   = 5 // d3d11_4.h
	vtVideoCreateProcessor      = 4 // d3d11.h，ID3D11VideoDevice
	vtVideoCreateInputView      = 8
	vtVideoCreateOutputView     = 9
	vtVideoCreateEnumerator     = 10
	vtEnumeratorCheckFormat     = 8
	vtEnumeratorGetCaps         = 9
	vtVideoSetTargetRect        = 13 // d3d11.h，ID3D11VideoContext
	vtVideoSetFrameFormat       = 27
	vtVideoSetSourceRect        = 30
	vtVideoSetDestRect          = 31
	vtVideoSetAutoProcessing    = 37
	vtVideoBlt                  = 53
	vtVideoSetRotation          = 63
	vtVideo1SetOutputColorSpace = 70 // d3d11_1.h，ID3D11VideoContext1
	vtVideo1SetStreamColorSpace = 74

	// mfobjects.h。IMFMediaType、IMFSample、IMFActivate、IMFMediaEvent 都继承 IMFAttributes。
	vtAttributesGetUINT32   = 7
	vtAttributesGetBlobSize = 14
	vtAttributesGetBlob     = 15
	vtAttributesSetUINT32   = 21
	vtAttributesSetUINT64   = 22
	vtAttributesSetGUID     = 24
	vtAttributesSetBlob     = 26
	vtActivateObject        = 33
	vtActivateShutdown      = 34
	vtEventGetType          = 33
	vtEventGetStatus        = 35
	vtGeneratorGetEvent     = 3
	vtSampleGetTime         = 35
	vtSampleSetTime         = 36
	vtSampleSetDuration     = 38
	vtSampleGetBuffer       = 40
	vtSampleContiguous      = 41
	vtBufferLock            = 3
	vtBufferUnlock          = 4
	vtBufferSetLength       = 6
	vtBufferGetMaxLength    = 7
	vtDXGIBufferGetResource = 3
	vtDXGIBufferSubresource = 4
	vtDXGIManagerReset      = 7

	// mftransform.h
	vtTransformStreamIDs     = 5
	vtTransformOutputInfo    = 7
	vtTransformAttributes    = 8
	vtTransformOutputTypes   = 14
	vtTransformSetInputType  = 15
	vtTransformSetOutputType = 16
	vtTransformCurrentOutput = 18
	vtTransformMessage       = 23
	vtTransformInput         = 24
	vtTransformOutput        = 25

	// mfidl.h，IMFVideoSampleAllocatorEx
	vtAllocatorSetManager   = 3
	vtAllocatorUninitialize = 4
	vtAllocatorAllocate     = 6
	vtAllocatorInitialize   = 7

	vtCodecSetValue = 9 // strmif.h，ICodecAPI
)

// winResult 是失败的 HRESULT。
type winResult uint32

const (
	// winerror.h
	eAccessDenied             winResult = 0x80070005
	dxgiErrorNotFound         winResult = 0x887a0002
	dxgiErrorNotAvailable     winResult = 0x887a0022
	dxgiErrorModeChange       winResult = 0x887a0025
	dxgiErrorAccessLost       winResult = 0x887a0026
	dxgiErrorWaitTimeout      winResult = 0x887a0027
	dxgiErrorSessionGone      winResult = 0x887a0028
	dxgiErrorAccessDenied     winResult = 0x887a002b
	mfErrorAllocatorEmpty     winResult = 0xc00d4a3e // mferror.h
	mfErrorTransformChange    winResult = 0xc00d6d61
	mfErrorTransformNeedInput winResult = 0xc00d6d72
)

func (r winResult) Error() string { return fmt.Sprintf("HRESULT 0x%08x", uint32(r)) }

// duplicationPending：切换显示模式、全屏程序切换或显卡驱动重置期间，桌面复制会短暂拿不到，稍后重试。
// 其他错误（例如混合显卡不支持）重试也没用。
func duplicationPending(r winResult) bool {
	switch r {
	case eAccessDenied, dxgiErrorNotFound, dxgiErrorNotAvailable, dxgiErrorModeChange,
		dxgiErrorAccessLost, dxgiErrorSessionGone, dxgiErrorAccessDenied:
		return true
	}
	return false
}

const (
	d3dDriverTypeUnknown = 0            // d3dcommon.h，指定了适配器时必须用它
	d3d11CreateFlags     = 0x20 | 0x800 // d3d11.h，BGRA_SUPPORT | VIDEO_SUPPORT
	d3d11SDKVersion      = 7

	dxgiFormatBGRA8 = 87 // dxgiformat.h
	dxgiFormatNV12  = 103

	d3d11BindShaderResource = 0x8
	d3d11BindRenderTarget   = 0x20
	d3d11BindVideoEncoder   = 0x400
	d3d11MiscGDICompatible  = 0x200

	d3d11FormatInput     = 1 // D3D11_VIDEO_PROCESSOR_FORMAT_SUPPORT
	d3d11FormatOutput    = 2
	d3d11CapsRotation    = 0x40 // D3D11_VIDEO_PROCESSOR_FEATURE_CAPS_ROTATION
	d3d11UsageSpeed      = 1    // D3D11_VIDEO_USAGE_OPTIMAL_SPEED
	d3d11VPTexture2D     = 1    // D3D11_VPIV/VPOV_DIMENSION_TEXTURE2D
	d3d11VPTexture2DList = 2    // D3D11_VPOV_DIMENSION_TEXTURE2DARRAY

	dxgiColorFullRGB709   = 0 // dxgicommon.h，RGB_FULL_G22_NONE_P709
	dxgiColorStudioYUV709 = 8 // YCBCR_STUDIO_G22_LEFT_P709

	coInitMultithreaded = 0          // objbase.h
	mfVersion           = 0x00020070 // mfapi.h，MF_SDK_VERSION << 16 | MF_API_VERSION
	mfStartupLite       = 1
	mftEnumHardware     = 0x04 | 0x40 // HARDWARE | SORTANDFILTER

	mftMessageFlush          = 0 // mftransform.h
	mftMessageSetD3DManager  = 2
	mftMessageBeginStreaming = 0x10000000
	mftMessageEndStreaming   = 0x10000001
	mftMessageStartOfStream  = 0x10000003
	mftOutputProvidesSamples = 0x100 | 0x200

	mfEventError      = 1 // mfobjects.h
	mfEventNeedInput  = 601
	mfEventHaveOutput = 602

	mfInterlaceProgressive = 2
	mfPrimariesBT709       = 2
	mfTransferBT709        = 5
	mfMatrixBT709          = 1
	mfRange16To235         = 2

	h264ProfileMain            = 77 // codecapi.h
	h264ProfileHigh            = 100
	h264ProfileConstrainedHigh = 257

	variantBool = 11 // wtypes.h
	variantUI4  = 19
)

type winRect struct{ left, top, right, bottom int32 }

type dxgiRational struct{ num, den uint32 }

type dxgiOutputDesc struct {
	name     [32]uint16
	desktop  winRect
	attached int32
	rotation uint32
	monitor  uintptr
}

type dxgiAdapterDesc1 struct {
	description                          [128]uint16
	vendor, device, subsystem, revision  uint32
	videoMemory, systemMemory, shareable uintptr
	luid                                 [2]uint32
	flags                                uint32
}

type dxgiDuplicationDesc struct {
	width, height            uint32 // DXGI_MODE_DESC
	refresh                  dxgiRational
	format, scanline, scaled uint32
	rotation                 uint32
	systemMemory             int32
}

type dxgiFrameInfo struct {
	presented, mouseMoved int64 // 0：没有新画面、鼠标没动
	accumulated           uint32
	coalesced, masked     int32
	pointerX, pointerY    int32
	pointerVisible        int32
	metadata, pointerSize uint32
}

type d3d11Texture2DDesc struct {
	width, height, mips, array, format uint32
	samples, sampleQuality             uint32
	usage, bind, cpu, misc             uint32
}

type d3d11ContentDesc struct {
	frameFormat               uint32
	inputRate                 dxgiRational
	inputWidth, inputHeight   uint32
	outputRate                dxgiRational
	outputWidth, outputHeight uint32
	usage                     uint32
}

type d3d11ProcessorCaps struct {
	device, feature, filter, inputFormat, autoStream, stereo, rates, inputs, states uint32
}

type d3d11InputViewDesc struct{ fourCC, dimension, mip, slice uint32 }

type d3d11OutputViewDesc struct{ dimension, mip, slice, count uint32 }

type d3d11Stream struct {
	enable                                                       int32
	output, frame, past, future                                  uint32
	pastViews, input, futureViews, pastRight, right, futureRight unsafe.Pointer
}

type mftTypeInfo struct{ major, subtype winGUID }

type mftOutputInfo struct{ flags, size, alignment uint32 }

type mftOutputData struct {
	stream uint32
	sample unsafe.Pointer
	status uint32
	events unsafe.Pointer
}

// winVariant 是 64 位系统上的 VARIANT（oaidl.h）。只用到 VT_UI4 和 VT_BOOL。
type winVariant struct {
	kind  uint16
	_     [3]uint16
	value uint64
	_     uint64
}

func variantUint32(v uint32) winVariant { return winVariant{kind: variantUI4, value: uint64(v)} }

// VARIANT_TRUE 是 16 位的 -1。
func variantTrue() winVariant { return winVariant{kind: variantBool, value: 0xffff} }

// packPair 是 MFSetAttributeSize、MFSetAttributeRatio 的写法：高 32 位在前。
func packPair(hi, lo int) uint64 { return uint64(uint32(hi))<<32 | uint64(uint32(lo)) }

// processorRotation 把 DXGI_MODE_ROTATION（1 是不转，2、3、4 是顺时针 90、180、270 度）换成
// D3D11_VIDEO_PROCESSOR_ROTATION（0 到 3，同样顺时针）。桌面复制给的是没转过的画面。
func processorRotation(dxgi uint32) uint32 {
	if dxgi < 2 || dxgi > 4 {
		return 0
	}
	return dxgi - 1
}
