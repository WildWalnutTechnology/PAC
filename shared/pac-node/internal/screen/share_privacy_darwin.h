// An attended local cover for ordinary windows. It never takes focus, grabs a
// display, changes system settings, or suppresses input. The picker decodes
// off the main thread. Window and consent state stay on the main thread.
#import <AppKit/AppKit.h>
#import "share_locale_darwin.h"
#import <Carbon/Carbon.h>
#import <ImageIO/ImageIO.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <fcntl.h>
#import <sys/stat.h>
#import <unistd.h>

#define PACPrivacyHint PACShareText(@"本机键鼠仍可用，通知和系统弹窗仍可见。按住 Esc 可停止共享。\n开启时，请按住本机 Shift 键并点「允许查看和控制」。")

// Only a local choice made before consent may supply a background. Keep just a
// downsampled, oriented bitmap for this session, with no URL or source metadata.
static NSImage *PACPrivacyReadImage(NSURL *url) {
    if (!url.isFileURL || !url.fileSystemRepresentation) return nil;
    int fd = open(url.fileSystemRepresentation, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC);
    if (fd < 0) return nil;
    struct stat st;
    if (fstat(fd, &st) || !S_ISREG(st.st_mode) || st.st_size < 8 || st.st_size > 16 * 1024 * 1024) {
        close(fd);
        return nil;
    }
    NSMutableData *data = [NSMutableData dataWithLength:(NSUInteger)st.st_size];
    uint8_t *bytes = data.mutableBytes;
    for (NSUInteger readSoFar = 0; readSoFar < data.length;) {
        ssize_t n = read(fd, bytes + readSoFar, data.length - readSoFar);
        if (n <= 0) { close(fd); return nil; }
        readSoFar += n;
    }
    close(fd);
    if (memcmp(bytes, "\x89PNG\r\n\x1a\n", 8) && memcmp(bytes, "\xff\xd8\xff", 3)) return nil;
    CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)data,
        (__bridge CFDictionaryRef)@{(__bridge NSString *)kCGImageSourceShouldCache:@NO});
    if (!source) return nil;
    CGImageRef bitmap = NULL;
    if (CGImageSourceGetCount(source) == 1 && CGImageSourceGetStatusAtIndex(source, 0) == kCGImageStatusComplete) {
        NSDictionary *info = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source, 0, NULL));
        int64_t width = [info[(__bridge NSString *)kCGImagePropertyPixelWidth] longLongValue];
        int64_t height = [info[(__bridge NSString *)kCGImagePropertyPixelHeight] longLongValue];
        if (width > 0 && width <= 16384 && height > 0 && height <= 16384 && width * height <= 40000000) {
            bitmap = CGImageSourceCreateThumbnailAtIndex(source, 0, (__bridge CFDictionaryRef)@{
                (__bridge NSString *)kCGImageSourceCreateThumbnailFromImageAlways:@YES,
                (__bridge NSString *)kCGImageSourceCreateThumbnailWithTransform:@YES,
                (__bridge NSString *)kCGImageSourceShouldCacheImmediately:@YES,
                (__bridge NSString *)kCGImageSourceThumbnailMaxPixelSize:@2048
            });
        }
    }
    CFRelease(source);
    if (!bitmap) return nil;
    NSImage *image = [[NSImage alloc] initWithCGImage:bitmap
        size:NSMakeSize(CGImageGetWidth(bitmap), CGImageGetHeight(bitmap))];
    CGImageRelease(bitmap);
    return image;
}

@interface PACPrivacyBackdrop : NSView
@property(nonatomic, strong) NSImage *picture;
@end

@implementation PACPrivacyBackdrop
- (BOOL)isOpaque { return YES; }
- (void)drawRect:(NSRect)dirtyRect {
    [[NSColor colorWithSRGBRed:10./255. green:10./255. blue:12./255. alpha:1] setFill];
    NSRectFill(self.bounds);
    if (!_picture || _picture.size.width <= 0 || _picture.size.height <= 0) return;
    CGFloat scale = MAX(NSWidth(self.bounds) / _picture.size.width, NSHeight(self.bounds) / _picture.size.height);
    if (scale <= 0) return;
    // Crop in source coordinates to keep drawing bounded for panoramas.
    NSSize size = NSMakeSize(NSWidth(self.bounds) / scale, NSHeight(self.bounds) / scale);
    NSRect crop = NSMakeRect((_picture.size.width - size.width)/2, (_picture.size.height - size.height)/2,
        size.width, size.height);
    // The local indication and stop instructions remain legible even on white.
    [_picture drawInRect:self.bounds fromRect:crop operation:NSCompositingOperationSourceOver fraction:0.20];
}
@end

// Mirroring can present only one NSScreen for multiple physical outputs.
static NSScreen *PACPrivacyDisplay(CGDirectDisplayID requested) {
    CGDirectDisplayID display = CGMainDisplayID();
    uint32_t count = 0;
    if (!display || (requested && requested != display) ||
        CGGetOnlineDisplayList(0, NULL, &count) != kCGErrorSuccess || count != 1 ||
        CGDisplayIsInMirrorSet(display) || !CGDisplayIsActive(display) || CGDisplayIsAsleep(display)) return nil;
    NSArray<NSScreen *> *screens = NSScreen.screens;
    NSScreen *screen = screens.firstObject;
    if (screens.count != 1 || [screen.deviceDescription[@"NSScreenNumber"] unsignedIntValue] != display ||
        NSWidth(screen.frame) < 640 || NSHeight(screen.frame) < 480) return nil;
    return screen;
}

// The exclusive control session cannot post events until ready. Also require a
// deliberate local key hold before starting. Never tap, log or consume events.
static BOOL PACPrivacyShiftHeld(void) {
    return CGEventSourceKeyState(kCGEventSourceStateHIDSystemState, kVK_Shift) ||
        CGEventSourceKeyState(kCGEventSourceStateHIDSystemState, kVK_RightShift);
}

API_AVAILABLE(macos(12.3))
@interface PACPrivacyPanel : NSPanel
- (instancetype)initWithFrame:(NSRect)frame;
- (void)setLocalPicture:(NSImage *)picture;
- (SCWindow *)excludedWindow:(NSArray<SCWindow *> *)windows;
@end

@implementation PACPrivacyPanel
- (BOOL)canBecomeKeyWindow { return NO; }
- (BOOL)canBecomeMainWindow { return NO; }

- (instancetype)initWithFrame:(NSRect)frame {
    self = [super initWithContentRect:frame styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
        backing:NSBackingStoreBuffered defer:NO];
    if (!self) return nil;
    self.title = PACShareText(@"PAC · 本机隐私屏");
    self.opaque = YES;
    self.backgroundColor = [NSColor colorWithSRGBRed:10./255. green:10./255. blue:12./255. alpha:1];
    self.hasShadow = NO;
    self.releasedWhenClosed = NO;
    self.hidesOnDeactivate = NO;
    self.ignoresMouseEvents = YES;
    self.animationBehavior = NSWindowAnimationBehaviorNone;
    self.collectionBehavior = NSWindowCollectionBehaviorIgnoresCycle;
    // Below modal dialogs, the Dock and the system menu bar. Never follow the
    // user to a new Space, force a full-screen transition or raise this again.
    self.level = NSFloatingWindowLevel;
    [self setFrame:frame display:NO];
    self.contentView = [[PACPrivacyBackdrop alloc] initWithFrame:NSMakeRect(0, 0, NSWidth(frame), NSHeight(frame))];

    NSColor *primary = [NSColor colorWithSRGBRed:241./255. green:243./255. blue:247./255. alpha:1];
    NSColor *muted = [NSColor colorWithWhite:184./255. alpha:1];
    NSTextField *title = [NSTextField wrappingLabelWithString:PACShareText(@"PAC 正在共享这台 Mac")];
    title.font = [NSFont systemFontOfSize:24 weight:NSFontWeightSemibold];
    title.textColor = primary;
    NSTextField *detail = [NSTextField wrappingLabelWithString:PACShareText(@"对方可查看屏幕并操作键鼠。本机键鼠仍然有效。")];
    detail.font = [NSFont systemFontOfSize:14];
    detail.textColor = muted;
    NSTextField *stop = [NSTextField wrappingLabelWithString:PACShareText(@"按住 Esc 停止共享并退出隐私屏")];
    stop.font = [NSFont systemFontOfSize:18 weight:NSFontWeightMedium];
    stop.textColor = primary;
    NSTextField *menu = [NSTextField wrappingLabelWithString:PACShareText(@"也可在菜单栏打开 PAC 屏幕共享，选择「停止共享」")];
    menu.font = [NSFont systemFontOfSize:14];
    menu.textColor = muted;
    for (NSTextField *field in @[title, detail, stop, menu]) {
        field.alignment = NSTextAlignmentCenter;
        field.preferredMaxLayoutWidth = MAX(1, NSWidth(frame) - 48);
    }
    NSStackView *stack = [NSStackView stackViewWithViews:@[title, detail, stop, menu]];
    stack.orientation = NSUserInterfaceLayoutOrientationVertical;
    stack.alignment = NSLayoutAttributeCenterX;
    stack.spacing = 12;
    [stack setCustomSpacing:32 afterView:detail];
    stack.translatesAutoresizingMaskIntoConstraints = NO;
    [self.contentView addSubview:stack];
    [NSLayoutConstraint activateConstraints:@[
        [stack.centerXAnchor constraintEqualToAnchor:self.contentView.centerXAnchor],
        [stack.centerYAnchor constraintEqualToAnchor:self.contentView.centerYAnchor]
    ]];
    return self;
}

- (void)setLocalPicture:(NSImage *)picture {
    PACPrivacyBackdrop *backdrop = (PACPrivacyBackdrop *)self.contentView;
    backdrop.picture = picture;
    backdrop.needsDisplay = YES;
}

// Match the actual cover in the same shareable-content snapshot as the display.
// A missing window must abort the share, never trigger an unfiltered retry.
- (SCWindow *)excludedWindow:(NSArray<SCWindow *> *)windows {
    NSInteger number = self.windowNumber;
    if (number <= 0 || !self.visible) return nil;
    for (SCWindow *window in windows) {
        if (window.windowID == number && window.owningApplication.processID == getpid() &&
            window.isOnScreen && window.windowLayer == self.level &&
            CGRectEqualToRect(window.frame, self.frame)) return window;
    }
    return nil;
}
@end
