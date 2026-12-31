//go:build darwin && cgo

#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

// FNV-1a 64：光标位图、尺寸和热点一起决定形状 id。
static uint64_t pac_cursor_hash(uint64_t h, const void *bytes, size_t length) {
    const unsigned char *p = (const unsigned char *)bytes;
    for (size_t i = 0; i < length; i++) {
        h ^= p[i];
        h *= 1099511628211ULL;
    }
    return h;
}

static void pac_cursor_hash_double(uint64_t *h, double v) {
    uint64_t u;
    memcpy(&u, &v, sizeof(u));
    *h = pac_cursor_hash(*h, &u, sizeof(u));
}

// 0：形状在 *id/*width/*height/*hotX/*hotY；id != last 时 *png/*pngLength 是 PNG
//    （生成失败则 png 为 NULL，调用方按没有位图处理）。-1：没有光标或图像。
int pac_cursor_current(uint64_t last, uint64_t *id, double *width, double *height,
                       double *hotX, double *hotY, unsigned char **png, long *pngLength) {
    @autoreleasepool {
        *png = NULL;
        *pngLength = 0;
        NSCursor *cursor = [NSCursor currentSystemCursor];
        NSImage *image = cursor.image;
        if (!cursor || !image) return -1;
        NSPoint hot = cursor.hotSpot;
        NSSize size = image.size;

        // 固定按 2x 渲染：最大的表示（视网膜上能到 10x）只会让哈希和位图体积白白变大。
        size_t pw = (size_t)ceil(size.width * 2.0);
        size_t ph = (size_t)ceil(size.height * 2.0);
        if (pw == 0 || ph == 0 || pw > 512 || ph > 512) return -1;

        CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        CGContextRef ctx = space
            ? CGBitmapContextCreate(NULL, pw, ph, 8, 0, space,
                                    kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big)
            : NULL;
        if (space) CGColorSpaceRelease(space);
        if (!ctx) return -1;

        [NSGraphicsContext saveGraphicsState];
        [NSGraphicsContext setCurrentContext:
            [NSGraphicsContext graphicsContextWithCGContext:ctx flipped:NO]];
        [image drawInRect:NSMakeRect(0, 0, (CGFloat)pw, (CGFloat)ph)
               fromRect:NSZeroRect operation:NSCompositingOperationCopy fraction:1.0];
        [NSGraphicsContext restoreGraphicsState];

        uint64_t hash = 1469598103934665603ULL;
        pac_cursor_hash_double(&hash, size.width);
        pac_cursor_hash_double(&hash, size.height);
        pac_cursor_hash_double(&hash, hot.x);
        pac_cursor_hash_double(&hash, hot.y);
        const unsigned char *pixels = CGBitmapContextGetData(ctx);
        if (pixels) {
            hash = pac_cursor_hash(hash, pixels,
                (size_t)CGBitmapContextGetBytesPerRow(ctx) * ph);
        }

        *id = hash;
        *width = size.width;
        *height = size.height;
        *hotX = hot.x;
        *hotY = hot.y;

        if (hash != last) {
            CGImageRef cg = CGBitmapContextCreateImage(ctx);
            if (cg) {
                NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithCGImage:cg];
                NSData *data = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
                if (data.length > 0 && data.length <= 1 << 20) {
                    unsigned char *copy = malloc(data.length);
                    if (copy) {
                        memcpy(copy, data.bytes, data.length);
                        *png = copy;
                        *pngLength = (long)data.length;
                    }
                }
                CGImageRelease(cg);
            }
        }
        CGContextRelease(ctx);
        return 0;
    }
}
