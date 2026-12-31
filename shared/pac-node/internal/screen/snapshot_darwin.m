//go:build darwin && cgo

#import "snapshot_darwin.h"
#import <ImageIO/ImageIO.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <VideoToolbox/VideoToolbox.h>

// Match Blank in image.go. Alpha and the row alignment bytes are not screen content.
static BOOL uniformBGRA(CVPixelBufferRef buffer, size_t width, size_t height) {
    const uint8_t *pixels = CVPixelBufferGetBaseAddress(buffer);
    size_t stride = CVPixelBufferGetBytesPerRow(buffer);
    if (!pixels || stride < width * 4) return YES;
    for (size_t y = 0; y < height; y++) {
        const uint8_t *p = pixels + y * stride;
        for (size_t x = 0; x < width; x++, p += 4) {
            if (p[0] != pixels[0] || p[1] != pixels[1] || p[2] != pixels[2]) return NO;
        }
    }
    return YES;
}

static BOOL lockSnapshot(CVPixelBufferRef buffer, size_t width, size_t height) {
    return buffer && CVPixelBufferGetWidth(buffer) == width && CVPixelBufferGetHeight(buffer) == height &&
        CVPixelBufferGetPixelFormatType(buffer) == kCVPixelFormatType_32BGRA &&
        CVPixelBufferLockBaseAddress(buffer, kCVPixelBufferLock_ReadOnly) == kCVReturnSuccess;
}

static int copySnapshot(CVPixelBufferRef buffer, size_t width, size_t height, NSData **pixels) {
    if (!lockSnapshot(buffer, width, height)) return PAC_SNAPSHOT_FALLBACK;
    NSMutableData *data = [NSMutableData dataWithCapacity:width * height * 4];
    const uint8_t *row = CVPixelBufferGetBaseAddress(buffer);
    for (size_t y = 0; y < height; y++, row += CVPixelBufferGetBytesPerRow(buffer)) [data appendBytes:row length:width * 4];
    CVPixelBufferUnlockBaseAddress(buffer, kCVPixelBufferLock_ReadOnly);
    *pixels = data;
    return PAC_SNAPSHOT_OK;
}

static int encodeSnapshot(CVPixelBufferRef buffer, size_t width, size_t height, NSData **jpeg) {
    if (!lockSnapshot(buffer, width, height)) return PAC_SNAPSHOT_FALLBACK;
    BOOL blank = uniformBGRA(buffer, width, height);
    CVPixelBufferUnlockBaseAddress(buffer, kCVPixelBufferLock_ReadOnly);
    if (blank) return PAC_SNAPSHOT_BLANK;

    // ImageIO avoids starting a Core Image rendering context in every short-lived command.
    CGImageRef image = NULL;
    if (VTCreateCGImageFromCVPixelBuffer(buffer, NULL, &image) != noErr || !image) return PAC_SNAPSHOT_FALLBACK;
    NSMutableData *data = [NSMutableData data];
    CGImageDestinationRef dest = CGImageDestinationCreateWithData((__bridge CFMutableDataRef)data, CFSTR("public.jpeg"), 1, NULL);
    if (dest) {
        // ImageIO's quality scale differs from Go's. 0.52 keeps UI detail and bytes close to Go JPEG 80.
        NSDictionary *options = @{(__bridge NSString *)kCGImageDestinationLossyCompressionQuality: @0.52};
        CGImageDestinationAddImage(dest, image, (__bridge CFDictionaryRef)options);
        if (CGImageDestinationFinalize(dest) && data.length) *jpeg = data;
        CFRelease(dest);
    }
    CGImageRelease(image);
    return *jpeg ? PAC_SNAPSHOT_OK : PAC_SNAPSHOT_FALLBACK;
}

static int snapshotError(NSError *error) API_AVAILABLE(macos(14.0)) {
    if (![error.domain isEqualToString:SCStreamErrorDomain]) return PAC_SNAPSHOT_FAILED;
    switch (error.code) {
        case SCStreamErrorUserDeclined:
        case SCStreamErrorUserStopped:
        case SCStreamErrorMissingEntitlements:
            return PAC_SNAPSHOT_DENIED;
        case SCStreamErrorInvalidParameter:
        case SCStreamErrorFailedNoMatchingApplicationContext:
            return PAC_SNAPSHOT_FALLBACK;
        default:
            return PAC_SNAPSHOT_FAILED;
    }
}

// Listing all windows takes longer than a picture. A command that compares many
// frames does it once: the filter shows windows that open later as well.
static int displayFilter(CGDirectDisplayID display, dispatch_time_t deadline, SCContentFilter **filter) API_AVAILABLE(macos(14.0)) {
    static SCContentFilter *kept;
    static CGDirectDisplayID keptDisplay;
    if (kept && keptDisplay == display) {
        *filter = kept;
        return PAC_SNAPSHOT_OK;
    }
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    __block SCShareableContent *content;
    __block NSError *queryError;
    [SCShareableContent getShareableContentExcludingDesktopWindows:NO onScreenWindowsOnly:YES
        completionHandler:^(SCShareableContent *found, NSError *error) {
            content = found;
            queryError = error;
            dispatch_semaphore_signal(done);
        }];
    if (dispatch_semaphore_wait(done, deadline)) return PAC_SNAPSHOT_FAILED;
    if (queryError) return snapshotError(queryError);

    SCDisplay *selected = nil;
    for (SCDisplay *candidate in content.displays) {
        if (candidate.displayID == display) { selected = candidate; break; }
    }
    if (!selected) return PAC_SNAPSHOT_DISPLAY_GONE;
    if (!CGPreflightScreenCaptureAccess()) return PAC_SNAPSHOT_DENIED;
    *filter = kept = [[SCContentFilter alloc] initWithDisplay:selected excludingWindows:@[]];
    keptDisplay = display;
    return PAC_SNAPSHOT_OK;
}

static int captureSnapshot(CGDirectDisplayID display, size_t width, size_t height, BOOL pixels, NSData **data) API_AVAILABLE(macos(14.0)) {
    dispatch_time_t deadline = dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC);
    SCContentFilter *filter = nil;
    int found = displayFilter(display, deadline, &filter);
    if (found != PAC_SNAPSHOT_OK) return found;
    SCStreamConfiguration *config = [SCStreamConfiguration new];
    config.showsCursor = !pixels;
    config.width = width;
    config.height = height;
    config.preservesAspectRatio = NO;
    config.pixelFormat = kCVPixelFormatType_32BGRA;
    config.colorSpaceName = kCGColorSpaceSRGB;

    // Keep results in the block until it signals. A late completion must never touch Go memory.
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    __block NSData *result;
    __block int status = PAC_SNAPSHOT_FAILED;
    [SCScreenshotManager captureSampleBufferWithFilter:filter configuration:config
        completionHandler:^(CMSampleBufferRef sample, NSError *error) {
            @autoreleasepool {
                if (error) {
                    status = snapshotError(error);
                } else if (sample && CMSampleBufferIsValid(sample)) {
                    NSArray *attachments = (__bridge NSArray *)CMSampleBufferGetSampleAttachmentsArray(sample, NO);
                    NSNumber *state = attachments.firstObject[SCStreamFrameInfoStatus];
                    if (state.integerValue == SCFrameStatusBlank || state.integerValue == SCFrameStatusStopped) {
                        status = PAC_SNAPSHOT_BLANK;
                    } else if (!state || state.integerValue == SCFrameStatusComplete || state.integerValue == SCFrameStatusStarted) {
                        CVPixelBufferRef buffer = CMSampleBufferGetImageBuffer(sample);
                        status = pixels ? copySnapshot(buffer, width, height, &result) : encodeSnapshot(buffer, width, height, &result);
                    }
                }
                dispatch_semaphore_signal(done);
            }
        }];
    if (dispatch_semaphore_wait(done, deadline)) return PAC_SNAPSHOT_FAILED;
    *data = result;
    return status;
}

CFDataRef pac_snapshot(CGDirectDisplayID display, size_t width, size_t height, int pixels, int *status) {
    @autoreleasepool {
        if (@available(macOS 14.0, *)) {
            NSData *data = nil;
            *status = captureSnapshot(display, width, height, pixels != 0, &data);
            return (__bridge_retained CFDataRef)data;
        }
        *status = PAC_SNAPSHOT_FALLBACK;
        return NULL;
    }
}
