// H.264 and HEVC for the live share: VideoToolbox's hardware encoder, with no B-frames.
//
// Ordinary sessions use low-latency rate control. Large, high-refresh streams can submit
// two pictures to the real-time encoder concurrently. The stream requests keyframes
// at the start of a stream and when the controller asks
// (decoder error, dropped frame). Output is an Annex B access unit, with the parameter sets in front of
// each keyframe, as screen-protocol-v2 section 3 requires.
#import <VideoToolbox/VideoToolbox.h>
#import <stdatomic.h>
#import "share_image_darwin.h"

static OSStatus PACShareParameterSet(CMFormatDescriptionRef format, size_t i, const uint8_t **set, size_t *size,
    size_t *count, int *lengthSize) {
    return CMFormatDescriptionGetMediaSubType(format) == kCMVideoCodecType_HEVC
        ? CMVideoFormatDescriptionGetHEVCParameterSetAtIndex(format, i, set, size, count, lengthSize)
        : CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, i, set, size, count, lengthSize);
}

// Builds an Annex B access unit from one encoded sample.
static NSData *PACShareAnnexB(CMSampleBufferRef sample, BOOL key) {
    CMFormatDescriptionRef format = CMSampleBufferGetFormatDescription(sample);
    CMBlockBufferRef block = CMSampleBufferGetDataBuffer(sample);
    if (!format || !block) return nil;
    static const uint8_t startCode[4] = {0, 0, 0, 1};
    int lengthSize = 4;
    size_t sets = 0;
    if (PACShareParameterSet(format, 0, NULL, NULL, &sets, &lengthSize) != noErr) return nil;
    if (lengthSize < 1 || lengthSize > 4) return nil;
    size_t total = CMBlockBufferGetDataLength(block);
    NSMutableData *out = [NSMutableData dataWithCapacity:total + 128];
    if (key) {
        for (size_t i = 0; i < sets; i++) {
            const uint8_t *set = NULL;
            size_t size = 0;
            if (PACShareParameterSet(format, i, &set, &size, NULL, NULL) != noErr) return nil;
            [out appendBytes:startCode length:4];
            [out appendBytes:set length:size];
        }
    }
    // A contiguous view of the block; copies only when the block is fragmented.
    char *bytes = NULL;
    size_t contiguous = 0;
    NSMutableData *copy = nil;
    if (CMBlockBufferGetDataPointer(block, 0, &contiguous, NULL, &bytes) != kCMBlockBufferNoErr || contiguous < total) {
        copy = [NSMutableData dataWithLength:total];
        if (CMBlockBufferCopyDataBytes(block, 0, total, copy.mutableBytes) != kCMBlockBufferNoErr) return nil;
        bytes = copy.mutableBytes;
    }
    size_t offset = 0;
    while (offset + (size_t)lengthSize <= total) {
        uint32_t length = 0;
        for (int i = 0; i < lengthSize; i++) length = (length << 8) | (uint8_t)bytes[offset + i];
        offset += lengthSize;
        if (length == 0 || offset + length > total) return nil;
        [out appendBytes:startCode length:4];
        [out appendBytes:bytes + offset length:length];
        offset += length;
    }
    return out.length ? out : nil;
}

static BOOL PACShareSampleIsKey(CMSampleBufferRef sample) {
    CFArrayRef attachments = CMSampleBufferGetSampleAttachmentsArray(sample, false);
    if (!attachments || CFArrayGetCount(attachments) == 0) return YES;
    CFDictionaryRef first = CFArrayGetValueAtIndex(attachments, 0);
    CFBooleanRef notSync = NULL;
    if (!CFDictionaryGetValueIfPresent(first, kCMSampleAttachmentKey_NotSync, (const void **)&notSync)) return YES;
    return notSync != kCFBooleanTrue;
}

static void PACShareSetInt(VTCompressionSessionRef session, CFStringRef key, int64_t value) {
    CFNumberRef number = CFNumberCreate(NULL, kCFNumberSInt64Type, &value);
    VTSessionSetProperty(session, key, number);
    CFRelease(number);
}

// VideoToolbox exports this profile (kVTProfileLevel_HEVC_Main444_AutoLevel) without declaring it in the
// SDK. By value, an encoder that lacks it refuses the property instead of the program failing to load.
static CFStringRef const PACShareHEVCMain444 = CFSTR("HEVC_Main444_AutoLevel");

static VTCompressionSessionRef PACShareOpenVideoSession(int width, int height, int fps, int kbps, int hevc, BOOL lowLatency) {
    BOOL full = hevc == PAC_SHARE_HEVC_444;
    BOOL hdr = hevc == PAC_SHARE_HEVC_HDR;
    NSDictionary *spec = @{
        (__bridge NSString *)kVTVideoEncoderSpecification_EnableLowLatencyRateControl: @(lowLatency),
        (__bridge NSString *)kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder: @YES,
    };
    // The input format is explicit for HEVC Main10 and the full chroma conversion.
    NSDictionary *source = @{
        (__bridge NSString *)kCVPixelBufferPixelFormatTypeKey: @(hdr ? kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange : kCVPixelFormatType_444YpCbCr8BiPlanarVideoRange),
        (__bridge NSString *)kCVPixelBufferIOSurfacePropertiesKey: @{},
    };
    VTCompressionSessionRef session = NULL;
    OSStatus status = VTCompressionSessionCreate(NULL, width, height,
        hevc ? kCMVideoCodecType_HEVC : kCMVideoCodecType_H264,
        (__bridge CFDictionaryRef)spec, (full || hdr) ? (__bridge CFDictionaryRef)source : NULL, NULL, NULL, NULL, &session);
    if (status != noErr || !session) return NULL;
    OSStatus realtime = VTSessionSetProperty(session, kVTCompressionPropertyKey_RealTime, kCFBooleanTrue);
    OSStatus ordered = VTSessionSetProperty(session, kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse);
    if (!lowLatency && (realtime != noErr || ordered != noErr)) {
        VTCompressionSessionInvalidate(session);
        CFRelease(session);
        return NULL;
    }
    // Constrained High: CABAC and 8x8 transforms (sharper text per bit) without B-frames.
    if (full || hdr) {
        CFStringRef profile = hdr ? kVTProfileLevel_HEVC_Main10_AutoLevel : PACShareHEVCMain444;
        if (VTSessionSetProperty(session, kVTCompressionPropertyKey_ProfileLevel, profile) != noErr) {
            VTCompressionSessionInvalidate(session);
            CFRelease(session);
            return NULL;
        }
    } else if (hevc)
        VTSessionSetProperty(session, kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_HEVC_Main_AutoLevel);
    else if (VTSessionSetProperty(session, kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_H264_ConstrainedHigh_AutoLevel) != noErr)
        VTSessionSetProperty(session, kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_H264_High_AutoLevel);
    // Keyframes only on request: a stream start or a controller's keyframe message.
    PACShareSetInt(session, kVTCompressionPropertyKey_MaxKeyFrameInterval, INT32_MAX);
    PACShareSetInt(session, kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, 86400);
    PACShareSetInt(session, kVTCompressionPropertyKey_ExpectedFrameRate, MAX(1, fps));
#if __MAC_OS_X_VERSION_MAX_ALLOWED >= 150000
    if (@available(macOS 15.0, *)) {
        if (!lowLatency) PACShareSetInt(session, kVTCompressionPropertyKey_MaximumRealTimeFrameRate, fps);
    }
#endif
    PACShareSetInt(session, kVTCompressionPropertyKey_AverageBitRate, (int64_t)MAX(250, kbps) * 1000);
    OSStatus primaries = VTSessionSetProperty(session, kVTCompressionPropertyKey_ColorPrimaries,
        hdr ? kCVImageBufferColorPrimaries_ITU_R_2020 : kCVImageBufferColorPrimaries_ITU_R_709_2);
    OSStatus transfer = VTSessionSetProperty(session, kVTCompressionPropertyKey_TransferFunction,
        hdr ? kCVImageBufferTransferFunction_SMPTE_ST_2084_PQ : kCVImageBufferTransferFunction_ITU_R_709_2);
    OSStatus matrix = VTSessionSetProperty(session, kVTCompressionPropertyKey_YCbCrMatrix,
        hdr ? kCVImageBufferYCbCrMatrix_ITU_R_2020 : kCVImageBufferYCbCrMatrix_ITU_R_709_2);
    if ((hdr && (primaries || transfer || matrix)) || VTCompressionSessionPrepareToEncodeFrames(session) != noErr) {
        VTCompressionSessionInvalidate(session);
        CFRelease(session);
        return NULL;
    }
    return session;
}

static VTCompressionSessionRef PACShareCreateVideoSession(int width, int height, int fps, int kbps, int hevc) {
    // Low-latency rate control accepts the 4:4:4 profile but its chroma is no sharper than 4:2:0.
    if (hevc == PAC_SHARE_HEVC_444 || hevc == PAC_SHARE_HEVC_HDR) return PACShareOpenVideoSession(width, height, fps, kbps, hevc, NO);
    // At large sizes low-latency rate control can block the capture queue for a
    // full 60 Hz interval even when the source runs faster. Keep the two-frame
    // bound below and never switch the default, auto or relay paths.
    if (fps > 60 && (int64_t)width * height > 1920 * 1080) {
        VTCompressionSessionRef fast = PACShareOpenVideoSession(width, height, fps, kbps, hevc, NO);
        if (fast) return fast;
    }
    VTCompressionSessionRef session = PACShareOpenVideoSession(width, height, fps, kbps, hevc, YES);
    // Not every Mac has low-latency rate control for HEVC.
    if (!session && hevc) session = PACShareOpenVideoSession(width, height, fps, kbps, hevc, NO);
    return session;
}

// Whether this Mac can encode the live share as H.264 (asked once).
static inline BOOL PACShareH264Available(void) {
    static BOOL available;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        VTCompressionSessionRef session = PACShareCreateVideoSession(1280, 720, 30, 4000, 0);
        available = session != NULL;
        if (session) {
            VTCompressionSessionInvalidate(session);
            CFRelease(session);
        }
    });
    return available;
}

// Whether it can encode HEVC in hardware. Not cached: asked once per session, off the main thread.
static inline BOOL PACShareHEVCAvailable(void) {
    VTCompressionSessionRef session = PACShareCreateVideoSession(1280, 720, 30, 4000, 1);
    if (!session) return NO;
    VTCompressionSessionInvalidate(session);
    CFRelease(session);
    return YES;
}

@interface PACShareH264Encoder : NSObject <PACShareEncoder>
@end

// Frames the hardware may hold at once. Two keep it busy at 60 fps even when one 4K frame
// takes longer than a frame interval; a picture arriving beyond that is skipped before it is
// encoded, so the reference chain never breaks.
static const int PACShareH264InFlight = 2;

// Frames inside one hardware session. Each session has its own, held by its output handlers, so a
// reset (new size) or a late callback never touches the count of the next session.
@interface PACShareFramesInFlight : NSObject {
@public
    atomic_int count;
}
@end

@implementation PACShareFramesInFlight
@end

// Do not advertise a driver which silently replaced the requested HDR color tags.
static BOOL PACShareHDRTags(CMSampleBufferRef sample) {
    CMFormatDescriptionRef d = CMSampleBufferGetFormatDescription(sample);
    if (!d) return NO;
    CFTypeRef p = CMFormatDescriptionGetExtension(d, kCMFormatDescriptionExtension_ColorPrimaries);
    CFTypeRef t = CMFormatDescriptionGetExtension(d, kCMFormatDescriptionExtension_TransferFunction);
    CFTypeRef m = CMFormatDescriptionGetExtension(d, kCMFormatDescriptionExtension_YCbCrMatrix);
    return p && t && m && CFEqual(p, kCVImageBufferColorPrimaries_ITU_R_2020) &&
        CFEqual(t, kCVImageBufferTransferFunction_SMPTE_ST_2084_PQ) && CFEqual(m, kCVImageBufferYCbCrMatrix_ITU_R_2020);
}

@implementation PACShareH264Encoder {
    VTCompressionSessionRef _session;
    PACShareFramesInFlight *_inFlight;
    int _width, _height, _fps, _kbps, _hevc;
    int64_t _clock;            // presentation time in microseconds, always increasing
    NSTimeInterval _lastWanted; // when a picture was last encoded or skipped
    VTPixelTransferSessionRef _toFull; // BGRA capture to 8-bit 4:4:4
}

- (void)dealloc {
    [self reset];
    if (_toFull) { VTPixelTransferSessionInvalidate(_toFull); CFRelease(_toFull); }
}

// The BGRA capture as video-range BT.709 4:4:4; NULL when it cannot be converted. The caller releases it.
- (CVPixelBufferRef)copyFullColor:(CVPixelBufferRef)buffer CF_RETURNS_RETAINED {
    if (!_toFull) {
        if (VTPixelTransferSessionCreate(NULL, &_toFull) != noErr) return NULL;
        VTSessionSetProperty(_toFull, kVTPixelTransferPropertyKey_RealTime, kCFBooleanTrue);
        // Only the matrix: like the 4:2:0 capture, the display's primaries are passed through.
        VTSessionSetProperty(_toFull, kVTPixelTransferPropertyKey_DestinationYCbCrMatrix, kCVImageBufferYCbCrMatrix_ITU_R_709_2);
    }
    CVPixelBufferPoolRef pool = VTCompressionSessionGetPixelBufferPool(_session);
    CVPixelBufferRef full = NULL;
    if (!pool || CVPixelBufferPoolCreatePixelBuffer(NULL, pool, &full) != kCVReturnSuccess) return NULL;
    if (VTPixelTransferSessionTransferImage(_toFull, buffer, full) == noErr) return full;
    CVPixelBufferRelease(full);
    return NULL;
}

- (void)reset {
    if (!_session) return;
    // Emit what the hardware still holds (each completion runs once), then end the session.
    VTCompressionSessionCompleteFrames(_session, kCMTimeInvalid);
    VTCompressionSessionInvalidate(_session);
    CFRelease(_session);
    _session = NULL;
    _inFlight = nil;
}

- (void)skipped { _lastWanted = NSProcessInfo.processInfo.systemUptime; }

- (void)encode:(CVPixelBufferRef)buffer config:(pac_share_config)config forceKeyframe:(BOOL)force
    completion:(void (^)(NSData *data, BOOL key))completion {
    int width = (int)CVPixelBufferGetWidth(buffer), height = (int)CVPixelBufferGetHeight(buffer);
    int fps = MAX(1, config.fps), kbps = MAX(250, config.bitrate);
    BOOL fresh = NO;
    // The frame rate picks the rate control mode, so a new one needs a new session.
    if (!_session || width != _width || height != _height || fps != _fps || config.hevc != _hevc) {
        [self reset];
        _session = PACShareCreateVideoSession(width, height, fps, kbps, config.hevc);
        if (!_session) { completion(nil, config.hevc == PAC_SHARE_HEVC_HDR); return; }
        _inFlight = [PACShareFramesInFlight new];
        _width = width;
        _height = height;
        _fps = fps;
        _kbps = kbps;
        _hevc = config.hevc;
        fresh = YES;
    }
    PACShareFramesInFlight *inFlight = _inFlight;
    if (!fresh && !force && atomic_load(&inFlight->count) >= PACShareH264InFlight) {
        [self skipped];
        completion(nil, NO);
        return;
    }
    CVPixelBufferRef full = NULL;
    if (config.hevc == PAC_SHARE_HEVC_444) {
        if (!(full = [self copyFullColor:buffer])) {
            [self reset];
            completion(nil, NO);
            return;
        }
        buffer = full;
    }
    if (kbps != _kbps) {
        PACShareSetInt(_session, kVTCompressionPropertyKey_AverageBitRate, (int64_t)kbps * 1000);
        _kbps = kbps;
    }
    NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
    _clock += pac_share_clock_step_us((int64_t)((now - _lastWanted) * 1e6), fps, config.idle_credit_ms);
    _lastWanted = now;
    NSDictionary *options = (force || fresh) ? @{(__bridge NSString *)kVTEncodeFrameOptionKey_ForceKeyFrame: @YES} : nil;
    atomic_fetch_add(&inFlight->count, 1);
    __block atomic_bool done = false;
    OSStatus status = VTCompressionSessionEncodeFrameWithOutputHandler(_session, buffer, CMTimeMake(_clock, 1000000),
        kCMTimeInvalid, (__bridge CFDictionaryRef)options, NULL,
        ^(OSStatus encodeStatus, VTEncodeInfoFlags flags, CMSampleBufferRef sample) {
            if (atomic_exchange(&done, true)) return; // the failed submission already completed it
            atomic_fetch_sub(&inFlight->count, 1);
            if (encodeStatus != noErr || !sample || (flags & kVTEncodeInfo_FrameDropped)) { completion(nil, NO); return; }
            BOOL key = PACShareSampleIsKey(sample);
            // An empty key signals an incompatible HDR encoder, unlike a transient frame drop.
            if (key && config.hevc == PAC_SHARE_HEVC_HDR && !PACShareHDRTags(sample)) { completion(nil, YES); return; }
            completion(PACShareAnnexB(sample, key), key);
        });
    if (full) CVPixelBufferRelease(full);
    if (status != noErr) {
        // The hardware session can be lost (sleep, GPU reset): the next buffer starts over with a keyframe.
        if (!atomic_exchange(&done, true)) {
            atomic_fetch_sub(&inFlight->count, 1);
            completion(nil, NO);
        }
        [self reset];
    }
}
@end

// One synthetic picture of one-pixel red and blue checks through the 4:4:4 path; nil when it fails.
// The caller checks the chroma format. Never opens a capture session.
static inline NSData *PACShareHEVC444Sample(void) {
    CVPixelBufferRef buffer = NULL;
    if (CVPixelBufferCreate(NULL, 640, 360, kCVPixelFormatType_32BGRA,
            (__bridge CFDictionaryRef)@{(__bridge NSString *)kCVPixelBufferIOSurfacePropertiesKey: @{}},
            &buffer) != kCVReturnSuccess) return nil;
    CVPixelBufferLockBaseAddress(buffer, 0);
    for (int y = 0; y < 360; y++) {
        uint32_t *row = (uint32_t *)((uint8_t *)CVPixelBufferGetBaseAddress(buffer) + y * CVPixelBufferGetBytesPerRow(buffer));
        for (int x = 0; x < 640; x++) row[x] = ((x ^ y) & 1) ? 0xff0000ff : 0xffff0000;
    }
    CVPixelBufferUnlockBaseAddress(buffer, 0);
    pac_share_config config = {.codec = 1, .hevc = PAC_SHARE_HEVC_444, .fps = 30, .bitrate = 4000};
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    __block NSData *sample = nil;
    PACShareH264Encoder *encoder = [PACShareH264Encoder new];
    [encoder encode:buffer config:config forceKeyframe:YES completion:^(NSData *data, BOOL key) {
        if (key) sample = data;
        dispatch_semaphore_signal(done);
    }];
    CVPixelBufferRelease(buffer);
    // reset waits for the hardware, so the completion has run by then.
    [encoder reset];
    dispatch_semaphore_wait(done, DISPATCH_TIME_FOREVER);
    return sample;
}

// Synthetic limited-range PQ ramp. No display, permission prompt or screen capture.
static inline NSData *PACShareHDRSample(void) {
    CVPixelBufferRef buffer = NULL;
    if (CVPixelBufferCreate(NULL, 640, 360, kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange,
            (__bridge CFDictionaryRef)@{(__bridge NSString *)kCVPixelBufferIOSurfacePropertiesKey: @{}},
            &buffer) != kCVReturnSuccess) return nil;
    if (CVPixelBufferLockBaseAddress(buffer, 0) != kCVReturnSuccess) { CVPixelBufferRelease(buffer); return nil; }
    for (size_t plane = 0; plane < 2; plane++) {
        for (size_t y = 0; y < CVPixelBufferGetHeightOfPlane(buffer, plane); y++) {
            uint16_t *row = (uint16_t *)((uint8_t *)CVPixelBufferGetBaseAddressOfPlane(buffer, plane)
                + y * CVPixelBufferGetBytesPerRowOfPlane(buffer, plane));
            for (int x = 0; x < 640; x++) row[x] = (plane ? 512 : 64 + x * 876 / 639) << 6;
        }
    }
    CVPixelBufferUnlockBaseAddress(buffer, 0);
    CVBufferSetAttachment(buffer, kCVImageBufferColorPrimariesKey, kCVImageBufferColorPrimaries_ITU_R_2020, kCVAttachmentMode_ShouldPropagate);
    CVBufferSetAttachment(buffer, kCVImageBufferTransferFunctionKey, kCVImageBufferTransferFunction_SMPTE_ST_2084_PQ, kCVAttachmentMode_ShouldPropagate);
    CVBufferSetAttachment(buffer, kCVImageBufferYCbCrMatrixKey, kCVImageBufferYCbCrMatrix_ITU_R_2020, kCVAttachmentMode_ShouldPropagate);
    pac_share_config c = {.codec = 1, .hevc = PAC_SHARE_HEVC_HDR, .fps = 60, .bitrate = 4000};
    PACShareH264Encoder *encoder = [PACShareH264Encoder new];
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    __block NSData *sample = nil;
    [encoder encode:buffer config:c forceKeyframe:YES completion:^(NSData *data, BOOL key) {
        if (key) sample = data;
        dispatch_semaphore_signal(done);
    }];
    CVPixelBufferRelease(buffer);
    [encoder reset];
    if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC))) return nil;
    return sample;
}

static inline id<PACShareEncoder> PACShareEncoderFor(int codec) {
    if (codec == 0) return [PACShareJPEGEncoder new];
    if (codec == 1 && PACShareH264Available()) return [PACShareH264Encoder new];
    return nil;
}
