//go:build darwin && cgo

#import <AppKit/AppKit.h>
#import <CoreAudio/CoreAudio.h>
#include <dlfcn.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include "host_layout_darwin.h"

// The call the system's own Lock Screen menu item uses; there is no public one.
typedef int (*lock_screen)(void);
static lock_screen lockFunction(void) {
    static lock_screen fn;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        void *login = dlopen("/System/Library/PrivateFrameworks/login.framework/login", RTLD_LAZY);
        if (login) fn = (lock_screen)dlsym(login, "SACLockScreenImmediate");
    });
    return fn;
}

int pac_lock_available(void) { return lockFunction() != NULL; }
int pac_lock_screen(void) {
    lock_screen lock = lockFunction();
    return lock ? lock() : -1;
}

uint32_t pac_output_device(void) {
    AudioObjectID device = kAudioObjectUnknown;
    UInt32 size = sizeof device;
    AudioObjectPropertyAddress address = {kAudioHardwarePropertyDefaultOutputDevice,
        kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain};
    if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &address, 0, NULL, &size, &device) != noErr) return 0;
    return device;
}

static const AudioObjectPropertyAddress muteAddress = {kAudioDevicePropertyMute,
    kAudioDevicePropertyScopeOutput, kAudioObjectPropertyElementMain};

// -1 when this output has no mute switch, as some HDMI and USB devices.
int pac_output_muted(uint32_t device) {
    UInt32 muted = 0, size = sizeof muted;
    Boolean settable = false;
    if (!AudioObjectHasProperty(device, &muteAddress) ||
        AudioObjectIsPropertySettable(device, &muteAddress, &settable) != noErr || !settable ||
        AudioObjectGetPropertyData(device, &muteAddress, 0, NULL, &size, &muted) != noErr) return -1;
    return muted != 0;
}

int pac_output_set_muted(uint32_t device, int muted) {
    UInt32 value = muted != 0;
    return AudioObjectSetPropertyData(device, &muteAddress, 0, NULL, sizeof value, &value) == noErr ? 0 : -1;
}

// CoreGraphics has these classes since macOS 11 without a public header.
@interface CGVirtualDisplayMode : NSObject
- (instancetype)initWithWidth:(NSUInteger)width height:(NSUInteger)height refreshRate:(double)rate;
@end
@interface CGVirtualDisplaySettings : NSObject
@property(nonatomic) unsigned int hiDPI;
@property(nonatomic, copy) NSArray *modes;
@end
@interface CGVirtualDisplayDescriptor : NSObject
@property(nonatomic, strong) dispatch_queue_t queue;
@property(nonatomic, copy) NSString *name;
@property(nonatomic) unsigned int maxPixelsWide, maxPixelsHigh, vendorID, productID, serialNum;
@property(nonatomic) CGSize sizeInMillimeters;
@end
@interface CGVirtualDisplay : NSObject
- (instancetype)initWithDescriptor:(CGVirtualDisplayDescriptor *)descriptor;
- (BOOL)applySettings:(CGVirtualDisplaySettings *)settings;
@property(nonatomic, readonly) CGDirectDisplayID displayID;
@end

static NSMutableDictionary<NSNumber *, CGVirtualDisplay *> *virtualDisplays(void) {
    static NSMutableDictionary *displays;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ displays = [NSMutableDictionary dictionary]; });
    return displays;
}

int pac_virtual_owned(uint32_t display) {
    @synchronized (virtualDisplays()) { return virtualDisplays()[@(display)] != nil; }
}

int pac_virtual_available(void) {
    return NSClassFromString(@"CGVirtualDisplay") && NSClassFromString(@"CGVirtualDisplayDescriptor") &&
        NSClassFromString(@"CGVirtualDisplaySettings") && NSClassFromString(@"CGVirtualDisplayMode");
}

// macOS may bring a high density display up at 1x. Without the wanted mode, 1x stays usable.
void pac_virtual_retina(uint32_t display, int width, int height) {
    @autoreleasepool {
        NSDictionary *all = @{(__bridge id)kCGDisplayShowDuplicateLowResolutionModes: @YES};
        for (int attempt = 0; attempt < 20; attempt++) {
            CGDisplayModeRef current = CGDisplayCopyDisplayMode(display);
            BOOL done = current && CGDisplayModeGetWidth(current) * 2 == (size_t)width &&
                CGDisplayModeGetPixelWidth(current) == (size_t)width;
            if (current) CGDisplayModeRelease(current);
            if (done) return;
            NSArray *modes = CFBridgingRelease(CGDisplayCopyAllDisplayModes(display, (__bridge CFDictionaryRef)all));
            for (id item in modes) {
                CGDisplayModeRef mode = (__bridge CGDisplayModeRef)item;
                if (CGDisplayModeGetPixelWidth(mode) == (size_t)width && CGDisplayModeGetPixelHeight(mode) == (size_t)height &&
                    CGDisplayModeGetWidth(mode) * 2 == (size_t)width) {
                    CGDisplaySetDisplayMode(display, mode, NULL);
                    break;
                }
            }
            usleep(50 * 1000);
        }
    }
}

uint32_t pac_virtual_add(int slot, int width, int height, int hidpi) {
    @autoreleasepool {
        // The local privacy cover hides a single display only: never add one it would leave open.
        if (atomic_load(&pac_privacy_active) || !pac_virtual_available()) return 0;
        CGVirtualDisplayDescriptor *descriptor = [NSClassFromString(@"CGVirtualDisplayDescriptor") new];
        descriptor.queue = dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0);
        descriptor.name = [NSString stringWithFormat:@"PAC Virtual %d", slot];
        descriptor.maxPixelsWide = width;
        descriptor.maxPixelsHigh = height;
        double density = hidpi ? 218 : 109;
        descriptor.sizeInMillimeters = CGSizeMake(width / density * 25.4, height / density * 25.4);
        // Stable per slot, so macOS restores the arrangement of the last session. It also restores
        // the mode, so a Retina display is another product.
        descriptor.vendorID = 0x5041;
        descriptor.productID = hidpi ? 0x4335 : 0x4332;
        descriptor.serialNum = slot;
        pac_layout_expect();
        CGVirtualDisplay *display = [[NSClassFromString(@"CGVirtualDisplay") alloc] initWithDescriptor:descriptor];
        if (!display) return 0;
        CGVirtualDisplaySettings *settings = [NSClassFromString(@"CGVirtualDisplaySettings") new];
        settings.hiDPI = hidpi != 0;
        // macOS only derives the 2x mode when both the pixel size and its half are listed.
        Class mode = NSClassFromString(@"CGVirtualDisplayMode");
        NSMutableArray *modes = [NSMutableArray arrayWithObject:
            [[mode alloc] initWithWidth:width height:height refreshRate:60]];
        if (hidpi) [modes addObject:[[mode alloc] initWithWidth:width / 2 height:height / 2 refreshRate:60]];
        settings.modes = modes;
        if (![display applySettings:settings] || display.displayID == kCGNullDirectDisplay) return 0;
        @synchronized (virtualDisplays()) { virtualDisplays()[@(display.displayID)] = display; }
        return display.displayID;
    }
}

int pac_virtual_remove(uint32_t display) {
    @autoreleasepool {
        pac_layout_expect();
        @synchronized (virtualDisplays()) { [virtualDisplays() removeObjectForKey:@(display)]; }
        return 0;
    }
}

// 0: PNG in *data; 1: concealed or transient; 2: no image.
int pac_clipboard_read_image(void **data, long *length, long *count) {
    @autoreleasepool {
        NSPasteboard *board = NSPasteboard.generalPasteboard;
        *data = NULL;
        *length = 0;
        *count = (long)board.changeCount;
        NSArray<NSPasteboardType> *types = board.types;
        if ([types containsObject:@"org.nspasteboard.ConcealedType"] ||
            [types containsObject:@"org.nspasteboard.TransientType"]) return 1;
        // A copied file also offers its icon as an image: that is not a picture to paste.
        if ([types containsObject:NSPasteboardTypeFileURL]) return 2;
        NSData *png = [board dataForType:NSPasteboardTypePNG];
        if (!png.length) {
            NSData *tiff = [board dataForType:NSPasteboardTypeTIFF];
            if (!tiff.length) return 2;
            png = [[NSBitmapImageRep imageRepWithData:tiff] representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
            if (!png.length) return 2;
        }
        *data = malloc(png.length);
        if (!*data) return -1;
        memcpy(*data, png.bytes, png.length);
        *length = (long)png.length;
        return 0;
    }
}

long pac_clipboard_write_image(const void *data, long length) {
    @autoreleasepool {
        NSData *png = [NSData dataWithBytes:data length:(NSUInteger)length];
        NSBitmapImageRep *image = [NSBitmapImageRep imageRepWithData:png];
        if (!image) return -1;
        NSPasteboard *board = NSPasteboard.generalPasteboard;
        [board clearContents];
        if (![board setData:png forType:NSPasteboardTypePNG]) return -1;
        // Some Mac apps still paste TIFF only.
        NSData *tiff = image.TIFFRepresentation;
        if (tiff) [board setData:tiff forType:NSPasteboardTypeTIFF];
        return (long)board.changeCount;
    }
}

// 0: NUL-terminated paths in *paths; 1: concealed or transient; 2: no files.
int pac_clipboard_read_files(char **paths, long *length, long *count) {
    @autoreleasepool {
        NSPasteboard *board = NSPasteboard.generalPasteboard;
        *paths = NULL;
        *length = 0;
        *count = (long)board.changeCount;
        NSArray<NSPasteboardType> *types = board.types;
        if (![types containsObject:NSPasteboardTypeFileURL]) return 2;
        if ([types containsObject:@"org.nspasteboard.ConcealedType"] ||
            [types containsObject:@"org.nspasteboard.TransientType"]) return 1;
        NSArray<NSURL *> *urls = [board readObjectsForClasses:@[NSURL.class]
            options:@{NSPasteboardURLReadingFileURLsOnlyKey: @YES}];
        NSMutableData *out = [NSMutableData data];
        for (NSURL *url in urls) {
            // Finder can hand out file reference URLs (file:///.file/id=…).
            const char *path = url.filePathURL.path.fileSystemRepresentation;
            if (path) [out appendBytes:path length:strlen(path) + 1];
        }
        if (!out.length) return 2;
        *paths = malloc(out.length);
        if (!*paths) return -1;
        memcpy(*paths, out.bytes, out.length);
        *length = (long)out.length;
        return 0;
    }
}

long pac_clipboard_write_files(const char *paths, long length) {
    @autoreleasepool {
        NSMutableArray<NSURL *> *urls = [NSMutableArray array];
        for (const char *p = paths; p < paths + length; p += strlen(p) + 1)
            [urls addObject:[NSURL fileURLWithFileSystemRepresentation:p isDirectory:NO relativeToURL:nil]];
        NSPasteboard *board = NSPasteboard.generalPasteboard;
        [board clearContents];
        return [board writeObjects:urls] ? (long)board.changeCount : -1;
    }
}
