package screen

import (
	"errors"
	"fmt"
	"unsafe"
)

// winGPU 是连着某块显示器的显卡上的 D3D11 设备。采集、缩放和编码都用它，画面不离开显存。
type winGPU struct {
	luid                           [2]uint32
	device, context, video, render *comObject // ID3D11Device、DeviceContext、VideoDevice、VideoContext1
	manager                        *comObject // IMFDXGIDeviceManager，把设备交给编码器
}

// findOutput 找显示器所在的显卡和输出。d.ID 为 0 时取第一块接着桌面的，只给编码探测用。
// 每次都新建工厂：旧工厂看不到之后插拔的显示器。
func findOutput(d Display) (adapter, output *comObject, luid [2]uint32, err error) {
	var factory *comObject
	if createDXGIFactory.Find() != nil {
		return nil, nil, luid, errors.New("DXGI is unavailable")
	}
	hr, _, _ := createDXGIFactory.Call(uintptr(unsafe.Pointer(&iidDXGIFactory1)), uintptr(unsafe.Pointer(&factory)))
	if err := comError("CreateDXGIFactory1", hr); err != nil {
		return nil, nil, luid, err
	}
	defer factory.release()
	for i := uintptr(0); ; i++ {
		var a *comObject
		if hr := factory.call(vtFactory1EnumAdapters1, i, uintptr(unsafe.Pointer(&a))); int32(hr) < 0 {
			return nil, nil, luid, comError("find the display's graphics adapter", uintptr(dxgiErrorNotFound))
		}
		for j := uintptr(0); ; j++ {
			var o *comObject
			if hr := a.call(vtAdapterEnumOutputs, j, uintptr(unsafe.Pointer(&o))); int32(hr) < 0 {
				break
			}
			var desc dxgiOutputDesc
			var info dxgiAdapterDesc1
			ok := int32(o.call(vtOutputGetDesc, uintptr(unsafe.Pointer(&desc)))) >= 0 && desc.attached != 0 &&
				(d.ID == 0 || uint32(desc.monitor) == d.ID && float64(desc.desktop.left) == d.X && float64(desc.desktop.top) == d.Y &&
					int(desc.desktop.right-desc.desktop.left) == d.PixelWidth && int(desc.desktop.bottom-desc.desktop.top) == d.PixelHeight) &&
				int32(a.call(vtAdapter1GetDesc1, uintptr(unsafe.Pointer(&info)))) >= 0
			if ok {
				return a, o, info.luid, nil
			}
			o.release()
		}
		a.release()
	}
}

func openGPU(adapter *comObject, luid [2]uint32) (*winGPU, error) {
	g := &winGPU{luid: luid}
	hr, _, _ := d3d11CreateDevice.Call(adapter.ptr(), d3dDriverTypeUnknown, 0, d3d11CreateFlags, 0, 0, d3d11SDKVersion,
		uintptr(unsafe.Pointer(&g.device)), 0, uintptr(unsafe.Pointer(&g.context)))
	if err := comError("D3D11CreateDevice", hr); err != nil {
		return nil, err
	}
	if err := g.open(); err != nil {
		g.close()
		return nil, err
	}
	return g, nil
}

func (g *winGPU) open() (err error) {
	// 编码器在自己的线程上用同一个设备。
	threads, err := g.device.query(&iidD3D11Multithread)
	if err != nil {
		return err
	}
	threads.call(vtMultithreadSetProtected, 1)
	threads.release()
	if g.video, err = g.device.query(&iidD3D11VideoDevice); err != nil {
		return err
	}
	if g.render, err = g.context.query(&iidD3D11VideoContext1); err != nil {
		return err
	}
	var token uint32
	hr, _, _ := mfCreateDXGIManager.Call(uintptr(unsafe.Pointer(&token)), uintptr(unsafe.Pointer(&g.manager)))
	if err := comError("MFCreateDXGIDeviceManager", hr); err != nil {
		return err
	}
	return comError("IMFDXGIDeviceManager.ResetDevice", g.manager.call(vtDXGIManagerReset, g.device.ptr(), uintptr(token)))
}

func (g *winGPU) close() {
	if g != nil {
		drop(&g.manager, &g.render, &g.video, &g.context, &g.device)
	}
}

// texture 建一张显存里的 BGRA 图。
func (g *winGPU) texture(w, h uint32, misc uint32) (*comObject, error) {
	desc := d3d11Texture2DDesc{width: w, height: h, mips: 1, array: 1, format: dxgiFormatBGRA8, samples: 1,
		bind: d3d11BindRenderTarget | d3d11BindShaderResource, misc: misc}
	var out *comObject
	err := comError("CreateTexture2D", g.device.call(vtDeviceCreateTexture2D, uintptr(unsafe.Pointer(&desc)), 0, uintptr(unsafe.Pointer(&out))))
	return out, err
}

func textureDesc(t *comObject) d3d11Texture2DDesc {
	var desc d3d11Texture2DDesc
	t.call(vtTexture2DGetDesc, uintptr(unsafe.Pointer(&desc)))
	return desc
}

// winScaler 用显卡的视频处理器把一张 BGRA 图缩放、转正，写成 NV12 或 BGRA。
type winScaler struct {
	gpu                        *winGPU
	key                        scalerKey
	enumerator, processor, src *comObject
}

type scalerKey struct {
	source           *comObject
	inW, inH         uint32
	outW, outH       uint32
	rotation, format uint32
}

func (s *winScaler) close() {
	drop(&s.src, &s.processor, &s.enumerator)
	s.key = scalerKey{}
}

func (s *winScaler) prepare(key scalerKey) error {
	if s.key == key {
		return nil
	}
	s.close()
	g := s.gpu
	rate := dxgiRational{60, 1}
	desc := d3d11ContentDesc{inputRate: rate, inputWidth: key.inW, inputHeight: key.inH,
		outputRate: rate, outputWidth: key.outW, outputHeight: key.outH, usage: d3d11UsageSpeed}
	if err := comError("CreateVideoProcessorEnumerator", g.video.call(vtVideoCreateEnumerator,
		uintptr(unsafe.Pointer(&desc)), uintptr(unsafe.Pointer(&s.enumerator)))); err != nil {
		return err
	}
	for _, need := range [...]struct{ format, use uint32 }{{dxgiFormatBGRA8, d3d11FormatInput}, {key.format, d3d11FormatOutput}} {
		var flags uint32
		if hr := s.enumerator.call(vtEnumeratorCheckFormat, uintptr(need.format), uintptr(unsafe.Pointer(&flags))); int32(hr) < 0 || flags&need.use == 0 {
			return fmt.Errorf("the video processor does not support format %d", need.format)
		}
	}
	if key.rotation != 0 {
		var caps d3d11ProcessorCaps
		if hr := s.enumerator.call(vtEnumeratorGetCaps, uintptr(unsafe.Pointer(&caps))); int32(hr) < 0 || caps.feature&d3d11CapsRotation == 0 {
			return errors.New("the video processor cannot rotate the picture")
		}
	}
	if err := comError("CreateVideoProcessor", g.video.call(vtVideoCreateProcessor,
		s.enumerator.ptr(), 0, uintptr(unsafe.Pointer(&s.processor)))); err != nil {
		return err
	}
	view := d3d11InputViewDesc{dimension: d3d11VPTexture2D}
	if err := comError("CreateVideoProcessorInputView", g.video.call(vtVideoCreateInputView, key.source.ptr(),
		s.enumerator.ptr(), uintptr(unsafe.Pointer(&view)), uintptr(unsafe.Pointer(&s.src)))); err != nil {
		return err
	}
	p := s.processor.ptr()
	from, to := winRect{right: int32(key.inW), bottom: int32(key.inH)}, winRect{right: int32(key.outW), bottom: int32(key.outH)}
	g.render.call(vtVideoSetTargetRect, p, 1, uintptr(unsafe.Pointer(&to)))
	g.render.call(vtVideoSetSourceRect, p, 0, 1, uintptr(unsafe.Pointer(&from)))
	g.render.call(vtVideoSetDestRect, p, 0, 1, uintptr(unsafe.Pointer(&to)))
	g.render.call(vtVideoSetFrameFormat, p, 0, 0) // 逐行
	// 不让驱动加降噪、锐化，文字要保持原样。
	g.render.call(vtVideoSetAutoProcessing, p, 0, 0)
	g.render.call(vtVideoSetRotation, p, 0, 1, uintptr(key.rotation))
	g.render.call(vtVideo1SetStreamColorSpace, p, 0, dxgiColorFullRGB709)
	color := uintptr(dxgiColorStudioYUV709)
	if key.format == dxgiFormatBGRA8 {
		color = dxgiColorFullRGB709
	}
	g.render.call(vtVideo1SetOutputColorSpace, p, color)
	s.key = key
	return nil
}

// draw 把整张 source 画到 target 第 slice 层左上角 w x h 的区域。
func (s *winScaler) draw(source, target *comObject, slice, rotation uint32, w, h int) error {
	in, out := textureDesc(source), textureDesc(target)
	if err := s.prepare(scalerKey{source, in.width, in.height, uint32(w), uint32(h), rotation, out.format}); err != nil {
		s.close()
		return err
	}
	view := d3d11OutputViewDesc{dimension: d3d11VPTexture2D}
	if out.array > 1 {
		view = d3d11OutputViewDesc{dimension: d3d11VPTexture2DList, slice: slice, count: 1}
	}
	var dest *comObject
	if err := comError("CreateVideoProcessorOutputView", s.gpu.video.call(vtVideoCreateOutputView, target.ptr(),
		s.enumerator.ptr(), uintptr(unsafe.Pointer(&view)), uintptr(unsafe.Pointer(&dest)))); err != nil {
		return err
	}
	defer dest.release()
	stream := d3d11Stream{enable: 1, input: unsafe.Pointer(s.src)}
	return comError("VideoProcessorBlt", s.gpu.render.call(vtVideoBlt, s.processor.ptr(), dest.ptr(), 0, 1, uintptr(unsafe.Pointer(&stream))))
}
