package screen

import (
	"errors"
	"fmt"
	"runtime"
	"sync"
	"time"
	"unsafe"
)

const (
	// 和 macOS 一样，硬件里同时最多两帧。
	encoderInFlight = 2
	// 送进去这么久还没编出来，算编码器卡死。
	encoderStall = 2 * time.Second
	// 平时只按请求发关键帧，这是没有请求时的上限。
	encoderGOP = 3000
	// 编码器排队之外再留几张，它可能晚一点才放手。
	encoderSamples = 6
)

// winEncoder 是一个 Media Foundation 硬件 H.264 编码器（异步 MFT）。它用事件要输入、报输出：
// 事件在自己的线程上等，收到输出就交给 emit；输入由采集线程送。对 MFT 的调用都在 mu 下。
// 流程见 Microsoft Learn「Asynchronous MFTs」和「H.264 Video Encoder」。
type winEncoder struct {
	activate, transform, events, codec, allocator *comObject

	in, out            uint32 // 流编号
	width, height      int
	fps, kbps          int
	emit               func(Frame)
	started            time.Time
	format             *winGUID
	parameters         []byte // MF_MT_MPEG_SEQUENCE_HEADER
	hevcSets           [3][]byte
	av1Header          []byte
	pumpDone           chan struct{}
	mu                 sync.Mutex
	credits            int // 编码器要了、还没给的输入数
	pending            []pendingFrame
	lastStamp, lastOut int64 // 最近一次送入、编出的时间戳
	closed             bool
	failure            error
}

// hardwareEncoders 列出 g 这块显卡的指定格式编码器。驱动没有登记显卡编号时列出全部。
// 列表要用 CoTaskMemFree 释放，里面的每一项各自 release。
func hardwareEncoders(g *winGPU, format *winGUID) (list **comObject, count uint32, err error) {
	input, output := mftTypeInfo{mfMediaTypeVideo, mfVideoFormatNV12}, mftTypeInfo{mfMediaTypeVideo, *format}
	if mfEnumerateTransforms.Find() != nil {
		return nil, 0, errors.New("this Windows version cannot list hardware encoders")
	}
	var adapter *comObject
	hr, _, _ := mfCreateAttributes.Call(uintptr(unsafe.Pointer(&adapter)), 1)
	if err := comError("MFCreateAttributes", hr); err != nil {
		return nil, 0, err
	}
	defer adapter.release()
	luid := g.luid
	adapter.call(vtAttributesSetBlob, uintptr(unsafe.Pointer(&mftEnumAdapterLUID)), uintptr(unsafe.Pointer(&luid)), unsafe.Sizeof(luid))
	for _, filter := range [...]*comObject{adapter, nil} {
		// 类别是按值传的 GUID：x64 传副本的地址，ARM64 上 16 字节的结构占两个寄存器。
		if runtime.GOARCH == "arm64" {
			words := *(*[2]uintptr)(unsafe.Pointer(&mftCategoryVideoEncoder))
			hr, _, _ = mfEnumerateTransforms.Call(words[0], words[1], mftEnumHardware, uintptr(unsafe.Pointer(&input)),
				uintptr(unsafe.Pointer(&output)), filter.ptr(), uintptr(unsafe.Pointer(&list)), uintptr(unsafe.Pointer(&count)))
		} else {
			category := mftCategoryVideoEncoder
			hr, _, _ = mfEnumerateTransforms.Call(uintptr(unsafe.Pointer(&category)), mftEnumHardware, uintptr(unsafe.Pointer(&input)),
				uintptr(unsafe.Pointer(&output)), filter.ptr(), uintptr(unsafe.Pointer(&list)), uintptr(unsafe.Pointer(&count)))
		}
		if err = comError("MFTEnum2", hr); err == nil && count > 0 && list != nil {
			return list, count, nil
		}
	}
	return nil, 0, errors.Join(errors.New("no matching hardware encoder"), err)
}

// newWinEncoder 逐个试编码器，直到有一个打得开。
func newWinEncoder(g *winGPU, format *winGUID, width, height, fps, kbps int, emit func(Frame)) (*winEncoder, error) {
	list, count, err := hardwareEncoders(g, format)
	if err != nil {
		return nil, err
	}
	defer coTaskMemFree.Call(uintptr(unsafe.Pointer(list)))
	var found *winEncoder
	var failures []error
	for _, activate := range unsafe.Slice(list, count) {
		if found != nil {
			activate.release()
			continue
		}
		e := &winEncoder{format: format, activate: activate, width: width, height: height, fps: max(1, fps), kbps: kbps, emit: emit}
		if err := e.open(g); err != nil {
			e.close()
			failures = append(failures, err)
			continue
		}
		found = e
	}
	if found == nil {
		return nil, errors.Join(failures...)
	}
	return found, nil
}

func (e *winEncoder) open(g *winGPU) (err error) {
	if err := comError("IMFActivate.ActivateObject", e.activate.call(vtActivateObject,
		uintptr(unsafe.Pointer(&iidMFTransform)), uintptr(unsafe.Pointer(&e.transform)))); err != nil {
		return err
	}
	var attributes *comObject
	if err := comError("IMFTransform.GetAttributes", e.transform.call(vtTransformAttributes, uintptr(unsafe.Pointer(&attributes)))); err != nil {
		return err
	}
	defer attributes.release()
	flag := func(key *winGUID) bool {
		var v uint32
		return int32(attributes.call(vtAttributesGetUINT32, uintptr(unsafe.Pointer(key)), uintptr(unsafe.Pointer(&v)))) >= 0 && v != 0
	}
	if !flag(&mfTransformAsync) || !flag(&mfSAD3D11Aware) {
		return errors.New("the encoder is not an asynchronous Direct3D 11 encoder")
	}
	if err := comError("unlock the encoder", attributes.call(vtAttributesSetUINT32, uintptr(unsafe.Pointer(&mfTransformAsyncUnlock)), 1)); err != nil {
		return err
	}
	// 只有一路输入输出的编码器可以不实现 GetStreamIDs，这时编号都是 0。
	if hr := e.transform.call(vtTransformStreamIDs, 1, uintptr(unsafe.Pointer(&e.in)), 1, uintptr(unsafe.Pointer(&e.out))); int32(hr) < 0 {
		e.in, e.out = 0, 0
	}
	if err := e.message(mftMessageSetD3DManager, g.manager.ptr()); err != nil {
		return err
	}
	if e.codec, err = e.transform.query(&iidCodecAPI); err != nil {
		return err
	}
	// 低延迟和码率控制要在定输出格式之前设。各家支持的项不同，设不上的由后面的检查兜底：
	// 输出重排或攒帧都会被发现。
	e.set(&codecLowLatency, variantTrue())
	e.set(&codecRateControlMode, variantUint32(0)) // CBR
	e.set(&codecBPictureCount, variantUint32(0))
	e.set(&codecGOPSize, variantUint32(encoderGOP))
	e.set(&codecMeanBitRate, variantUint32(e.bitrate()))
	input, err := e.setTypes()
	if err != nil {
		return err
	}
	defer input.release()
	var info mftOutputInfo
	if err := comError("IMFTransform.GetOutputStreamInfo", e.transform.call(vtTransformOutputInfo, uintptr(e.out), uintptr(unsafe.Pointer(&info)))); err != nil {
		return err
	}
	if info.flags&mftOutputProvidesSamples == 0 {
		return errors.New("the encoder does not allocate its own output")
	}
	if err := e.openAllocator(g, input); err != nil {
		return err
	}
	if e.events, err = e.transform.query(&iidMFMediaEventGenerator); err != nil {
		return err
	}
	e.started = time.Now()
	e.pumpDone = make(chan struct{})
	go e.pump()
	if err := e.message(mftMessageBeginStreaming, 0); err != nil {
		return err
	}
	return e.message(mftMessageStartOfStream, 0)
}

func (e *winEncoder) bitrate() uint32 { return uint32(max(250, e.kbps)) * 1000 }

func (e *winEncoder) set(key *winGUID, value winVariant) bool {
	return int32(e.codec.call(vtCodecSetValue, uintptr(unsafe.Pointer(key)), uintptr(unsafe.Pointer(&value)))) >= 0
}

func (e *winEncoder) message(kind, param uintptr) error {
	return comError(fmt.Sprintf("encoder message 0x%x", kind), e.transform.call(vtTransformMessage, kind, param))
}

// mediaType 建一个和输入输出共有的视频格式描述。
func (e *winEncoder) mediaType(subtype *winGUID) (*comObject, error) {
	var t *comObject
	hr, _, _ := mfCreateMediaType.Call(uintptr(unsafe.Pointer(&t)))
	if err := comError("MFCreateMediaType", hr); err != nil {
		return nil, err
	}
	t.call(vtAttributesSetGUID, uintptr(unsafe.Pointer(&mfMTMajorType)), uintptr(unsafe.Pointer(&mfMediaTypeVideo)))
	t.call(vtAttributesSetGUID, uintptr(unsafe.Pointer(&mfMTSubtype)), uintptr(unsafe.Pointer(subtype)))
	for key, v := range map[*winGUID]uint64{
		&mfMTFrameSize: packPair(e.width, e.height), &mfMTFrameRate: packPair(e.fps, 1), &mfMTPixelAspect: packPair(1, 1),
	} {
		t.call(vtAttributesSetUINT64, uintptr(unsafe.Pointer(key)), uintptr(v))
	}
	for key, v := range map[*winGUID]uint32{
		&mfMTInterlaceMode: mfInterlaceProgressive, &mfMTPrimaries: mfPrimariesBT709, &mfMTTransfer: mfTransferBT709,
		&mfMTMatrix: mfMatrixBT709, &mfMTNominalRange: mfRange16To235,
	} {
		t.call(vtAttributesSetUINT32, uintptr(unsafe.Pointer(key)), uintptr(v))
	}
	return t, nil
}

// setTypes 先定输出再定输入，H.264 编码器要求这个顺序。回的输入格式用来分配图。
func (e *winEncoder) setTypes() (*comObject, error) {
	output, err := e.mediaType(e.format)
	if err != nil {
		return nil, err
	}
	defer output.release()
	output.call(vtAttributesSetUINT32, uintptr(unsafe.Pointer(&mfMTAvgBitrate)), uintptr(e.bitrate()))
	profiles := []uintptr{h264ProfileConstrainedHigh, h264ProfileHigh, h264ProfileMain}
	switch e.format {
	case &mfVideoFormatHEVC:
		profiles = []uintptr{1} // Main, 8-bit 4:2:0
	case &mfVideoFormatAV1:
		profiles = []uintptr{0} // Main is selected by the NV12 input, verify the sequence header.
	}
	for _, profile := range profiles {
		if profile != 0 {
			output.call(vtAttributesSetUINT32, uintptr(unsafe.Pointer(&mfMTMPEG2Profile)), profile)
		}
		if err = comError("IMFTransform.SetOutputType", e.transform.call(vtTransformSetOutputType, uintptr(e.out), output.ptr(), 0)); err == nil {
			break
		}
	}
	if err != nil {
		return nil, err
	}
	input, err := e.mediaType(&mfVideoFormatNV12)
	if err != nil {
		return nil, err
	}
	if err := comError("IMFTransform.SetInputType", e.transform.call(vtTransformSetInputType, uintptr(e.in), input.ptr(), 0)); err != nil {
		input.release()
		return nil, err
	}
	return input, nil
}

// openAllocator 准备一组 NV12 图。编码器和驱动都放手之后，一张图才会回到池子里再用。
func (e *winEncoder) openAllocator(g *winGPU, input *comObject) error {
	var err error
	for _, bind := range [...]uintptr{d3d11BindRenderTarget | d3d11BindVideoEncoder, d3d11BindRenderTarget} {
		hr, _, _ := mfCreateAllocator.Call(uintptr(unsafe.Pointer(&iidMFSampleAllocatorEx)), uintptr(unsafe.Pointer(&e.allocator)))
		if err := comError("MFCreateVideoSampleAllocatorEx", hr); err != nil {
			return err
		}
		if err := comError("IMFVideoSampleAllocatorEx.SetDirectXManager", e.allocator.call(vtAllocatorSetManager, g.manager.ptr())); err != nil {
			return err
		}
		var attributes *comObject
		hr, _, _ = mfCreateAttributes.Call(uintptr(unsafe.Pointer(&attributes)), 1)
		if err := comError("MFCreateAttributes", hr); err != nil {
			return err
		}
		attributes.call(vtAttributesSetUINT32, uintptr(unsafe.Pointer(&mfSAD3D11BindFlags)), bind)
		err = comError("IMFVideoSampleAllocatorEx.InitializeSampleAllocatorEx",
			e.allocator.call(vtAllocatorInitialize, encoderInFlight, encoderSamples, attributes.ptr(), input.ptr()))
		attributes.release()
		if err == nil {
			return nil
		}
		drop(&e.allocator)
	}
	return err
}

// sample 取一张空闲的图和它在显存里的位置。都在用时三个都是 nil。
func (e *winEncoder) sample() (sample, texture *comObject, slice uint32, err error) {
	hr := e.allocator.call(vtAllocatorAllocate, uintptr(unsafe.Pointer(&sample)))
	if winResult(uint32(hr)) == mfErrorAllocatorEmpty {
		return nil, nil, 0, nil
	}
	if err := comError("IMFVideoSampleAllocator.AllocateSample", hr); err != nil {
		return nil, nil, 0, err
	}
	var buffer, surface *comObject
	defer func() {
		surface.release()
		buffer.release()
		if err != nil {
			sample.release()
			sample = nil
		}
	}()
	if err := comError("IMFSample.GetBufferByIndex", sample.call(vtSampleGetBuffer, 0, uintptr(unsafe.Pointer(&buffer)))); err != nil {
		return sample, nil, 0, err
	}
	// 刚分配的缓冲区长度是 0，有的编码器会当成空输入。
	var size uint32
	if int32(buffer.call(vtBufferGetMaxLength, uintptr(unsafe.Pointer(&size)))) >= 0 {
		buffer.call(vtBufferSetLength, uintptr(size))
	}
	if surface, err = buffer.query(&iidMFDXGIBuffer); err != nil {
		return sample, nil, 0, err
	}
	if err := comError("IMFDXGIBuffer.GetSubresourceIndex", surface.call(vtDXGIBufferSubresource, uintptr(unsafe.Pointer(&slice)))); err != nil {
		return sample, nil, 0, err
	}
	err = comError("IMFDXGIBuffer.GetResource", surface.call(vtDXGIBufferGetResource,
		uintptr(unsafe.Pointer(&iidD3D11Texture2D)), uintptr(unsafe.Pointer(&texture))))
	return sample, texture, slice, err
}

// ready：编码器还能不能再收一帧。卡住或出过错时回错误。
func (e *winEncoder) ready() (bool, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.failure == nil && len(e.pending) > 0 && time.Since(e.pending[0].submitted) > encoderStall {
		e.failure = errors.New("the encoder stopped responding")
	}
	return e.credits > 0 && len(e.pending) < encoderInFlight, e.failure
}

func (e *winEncoder) inFlight() int {
	e.mu.Lock()
	defer e.mu.Unlock()
	return len(e.pending)
}

// setBitrate 在编码途中换码率，参考链不断。
func (e *winEncoder) setBitrate(kbps int) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.kbps = kbps
	return e.set(&codecMeanBitRate, variantUint32(e.bitrate()))
}

// submit 送一帧。调用方刚从 ready 得到 true，而输入只有它送，所以额度一定还在。
func (e *winEncoder) submit(sample *comObject, key bool, frame Frame, began time.Time) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	// 屏幕不动时不送帧，时间戳用真实时间，码率控制才知道空了多久。
	stamp := max(time.Since(e.started).Nanoseconds()/100, e.lastStamp+stampSpacing)
	sample.call(vtSampleSetTime, uintptr(stamp))
	sample.call(vtSampleSetDuration, uintptr(10_000_000/e.fps))
	if key && !e.set(&codecForceKeyFrame, variantUint32(1)) && e.lastStamp != 0 {
		return errors.New("the encoder cannot produce a keyframe on request")
	}
	// 先登记再送：输出可能在 ProcessInput 返回前就好了，但要等 mu。
	e.pending = append(e.pending, pendingFrame{stamp, frame, began})
	if err := comError("IMFTransform.ProcessInput", e.transform.call(vtTransformInput, uintptr(e.in), sample.ptr(), 0)); err != nil {
		e.pending = e.pending[:len(e.pending)-1]
		return err
	}
	e.credits--
	e.lastStamp = stamp
	return nil
}

func (e *winEncoder) fail(err error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.failure == nil && !e.closed {
		e.failure = err
	}
}

// pump 在自己的线程上等编码器的事件，直到编码器关闭。
func (e *winEncoder) pump() {
	defer close(e.pumpDone)
	leave, err := enterCOM()
	if err != nil {
		e.fail(err)
		return
	}
	defer leave()
	for {
		var event *comObject
		if err := comError("IMFMediaEventGenerator.GetEvent", e.events.call(vtGeneratorGetEvent, 0, uintptr(unsafe.Pointer(&event)))); err != nil {
			e.fail(err) // 正常关闭时是 MF_E_SHUTDOWN，fail 会忽略
			return
		}
		var kind, status uint32
		event.call(vtEventGetType, uintptr(unsafe.Pointer(&kind)))
		event.call(vtEventGetStatus, uintptr(unsafe.Pointer(&status)))
		event.release()
		err := comError("encoder event", uintptr(status))
		switch {
		case err != nil:
		case kind == mfEventError:
			err = errors.New("the encoder reported an error")
		case kind == mfEventNeedInput:
			e.mu.Lock()
			e.credits++
			e.mu.Unlock()
		case kind == mfEventHaveOutput:
			err = e.output()
		}
		if err != nil {
			e.fail(err)
			return
		}
	}
}

func (e *winEncoder) output() error {
	data, stamp, err := e.take()
	if err != nil || data == nil {
		return err
	}
	at := time.Now()
	e.mu.Lock()
	if e.closed {
		e.mu.Unlock()
		return nil
	}
	if stamp <= e.lastOut {
		e.mu.Unlock()
		return errors.New("the encoder reorders pictures")
	}
	e.lastOut = stamp
	frame, ok := takePending(&e.pending, stamp)
	parameters := e.parameters
	e.mu.Unlock()
	if !ok {
		return errors.New("the encoder returned an unknown picture")
	}
	f := frame.frame
	switch e.format {
	case &mfVideoFormatHEVC:
		f.Data, f.Key, err = hevcAccessUnit(data, parameters, &e.hevcSets)
	case &mfVideoFormatAV1:
		f.Data, f.Key, err = av1AccessUnit(data, parameters, &e.av1Header)
	default:
		f.Data, f.Key, err = h264AccessUnit(data, parameters)
	}
	if err != nil {
		return err
	}
	f.Codec, f.Width, f.Height = CodecH264, e.width, e.height
	f.EncodeMs = float64(at.Sub(frame.submitted).Microseconds()) / 1000
	e.emit(f)
	return nil
}

// take 取一段编好的数据。编码器换了输出格式时先认下新格式，这次没有数据。
func (e *winEncoder) take() ([]byte, int64, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.closed {
		return nil, 0, nil
	}
	out := mftOutputData{stream: e.out}
	var status uint32
	hr := e.transform.call(vtTransformOutput, 0, 1, uintptr(unsafe.Pointer(&out)), uintptr(unsafe.Pointer(&status)))
	sample, events := (*comObject)(out.sample), (*comObject)(out.events)
	defer sample.release()
	defer events.release()
	switch winResult(uint32(hr)) {
	case mfErrorTransformNeedInput:
		return nil, 0, nil
	case mfErrorTransformChange:
		var t *comObject
		if err := comError("IMFTransform.GetOutputAvailableType", e.transform.call(vtTransformOutputTypes, uintptr(e.out), 0, uintptr(unsafe.Pointer(&t)))); err != nil {
			return nil, 0, err
		}
		defer t.release()
		e.parameters = nil
		e.hevcSets = [3][]byte{}
		e.av1Header = nil
		return nil, 0, comError("IMFTransform.SetOutputType", e.transform.call(vtTransformSetOutputType, uintptr(e.out), t.ptr(), 0))
	}
	if err := comError("IMFTransform.ProcessOutput", hr); err != nil {
		return nil, 0, err
	}
	if sample == nil {
		return nil, 0, errors.New("the encoder returned no sample")
	}
	var stamp int64
	if err := comError("IMFSample.GetSampleTime", sample.call(vtSampleGetTime, uintptr(unsafe.Pointer(&stamp)))); err != nil {
		return nil, 0, err
	}
	var buffer *comObject
	if err := comError("IMFSample.ConvertToContiguousBuffer", sample.call(vtSampleContiguous, uintptr(unsafe.Pointer(&buffer)))); err != nil {
		return nil, 0, err
	}
	defer buffer.release()
	var bytes *byte
	var size uint32
	if err := comError("IMFMediaBuffer.Lock", buffer.call(vtBufferLock, uintptr(unsafe.Pointer(&bytes)), 0, uintptr(unsafe.Pointer(&size)))); err != nil {
		return nil, 0, err
	}
	data := append(make([]byte, 0, size), unsafe.Slice(bytes, size)...)
	buffer.call(vtBufferUnlock)
	e.readParameters()
	return data, stamp, nil
}

// readParameters 读媒体类型里的 SPS、PPS，只读一次。多数编码器会直接写进关键帧。
func (e *winEncoder) readParameters() {
	if e.parameters != nil {
		return
	}
	e.parameters = []byte{}
	var t *comObject
	if int32(e.transform.call(vtTransformCurrentOutput, uintptr(e.out), uintptr(unsafe.Pointer(&t)))) < 0 {
		return
	}
	defer t.release()
	key := uintptr(unsafe.Pointer(&mfMTSequenceHeader))
	var size uint32
	if int32(t.call(vtAttributesGetBlobSize, key, uintptr(unsafe.Pointer(&size)))) < 0 || size == 0 || size > 4096 {
		return
	}
	header := make([]byte, size)
	if int32(t.call(vtAttributesGetBlob, key, uintptr(unsafe.Pointer(&header[0])), uintptr(size), 0)) >= 0 {
		e.parameters = header
	}
}

func (e *winEncoder) close() {
	e.mu.Lock()
	e.closed = true
	if e.pumpDone != nil {
		e.message(mftMessageFlush, 0)
		e.message(mftMessageEndStreaming, 0)
	}
	e.mu.Unlock()
	// 关闭后 GetEvent 返回 MF_E_SHUTDOWN，事件线程随之结束。
	e.activate.call(vtActivateShutdown)
	if e.pumpDone != nil {
		select {
		case <-e.pumpDone:
		case <-time.After(time.Second):
			// 驱动没有唤醒事件线程：它还在用这些对象，宁可留着不放，也不能释放后再用。
			return
		}
	}
	if e.allocator != nil {
		e.allocator.call(vtAllocatorUninitialize)
	}
	drop(&e.allocator, &e.codec, &e.events, &e.transform, &e.activate)
}
