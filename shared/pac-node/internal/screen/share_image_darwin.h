#import <CoreImage/CoreImage.h>
#import <CoreVideo/CoreVideo.h>
#import <ImageIO/ImageIO.h>
#import <AppKit/NSColorSpace.h>
#import <math.h>
#include "share_config_darwin.h"

// Protocol 1 sizing: the display's points with the long edge capped at 1440.
static inline CGSize PACShareFrameSize(NSInteger width, NSInteger height) {
    double scale = MIN(1.0, MIN(1440.0 / width, 1440.0 / height));
    return CGSizeMake(MAX(1, lround(width * scale)), MAX(1, lround(height * scale)));
}

static inline CIContext *PACShareImageContext(void) {
    return [CIContext contextWithOptions:@{kCIContextCacheIntermediates: @NO}];
}

static inline NSData *PACShareJPEGQuality(CIContext *context, CVPixelBufferRef buffer, double quality) {
    return [context JPEGRepresentationOfImage:[CIImage imageWithCVPixelBuffer:buffer]
        colorSpace:NSColorSpace.sRGBColorSpace.CGColorSpace
        options:@{(__bridge NSString *)kCGImageDestinationLossyCompressionQuality: @(quality)}];
}

static inline NSData *PACShareJPEG(CIContext *context, CVPixelBufferRef buffer) {
    return PACShareJPEGQuality(context, buffer, 0.62);
}

// One codec of the live share: JPEG here, H.264 (VideoToolbox) in share_h264_darwin.h.
// Encoders run on the session's serial frame queue only.
@protocol PACShareEncoder <NSObject>
// Encode one captured buffer with the session's current configuration (quality, bitrate, fps).
// completion runs exactly once, on any thread, in submission order; data is nil when the buffer
// produced no frame.
- (void)encode:(CVPixelBufferRef)buffer config:(pac_share_config)config forceKeyframe:(BOOL)force
    completion:(void (^)(NSData *data, BOOL key))completion;
@optional
// A picture was skipped before encoding because the session cannot send yet. That wait is not
// idle time: crediting it would make frames larger just when the link is behind.
- (void)skipped;
@end

@interface PACShareJPEGEncoder : NSObject <PACShareEncoder>
@property(nonatomic, strong) CIContext *context;
@end

@implementation PACShareJPEGEncoder
- (instancetype)init {
    if ((self = [super init])) _context = PACShareImageContext();
    return self;
}
// Every JPEG frame is a keyframe.
- (void)encode:(CVPixelBufferRef)buffer config:(pac_share_config)config forceKeyframe:(BOOL)force
    completion:(void (^)(NSData *data, BOOL key))completion {
    completion(PACShareJPEGQuality(_context, buffer, config.quality), YES);
}
@end
