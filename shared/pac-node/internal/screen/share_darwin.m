//go:build darwin && cgo

#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import "share_config_darwin.h"
#import "share_audio_darwin.h"
#import "share_microphone_darwin.h"
#import "share_privacy_darwin.h"
#import "share_h264_darwin.h"
#import "host_layout_darwin.h"
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <IOKit/pwr_mgt/IOPMLib.h>
#import <Security/AuthSession.h>
#import <unistd.h>
#import <mach/mach_time.h>
#import "_cgo_export.h"

// Exercise the same CI encoder with synthetic one-pixel red/blue checks.
// This probe never opens a capture session or reads a display.
int pac_share_jpeg_probe(void *output, int capacity) {
    @autoreleasepool {
        CVPixelBufferRef buffer = NULL;
        if (CVPixelBufferCreate(NULL, 32, 32, kCVPixelFormatType_32BGRA,
                (__bridge CFDictionaryRef)@{(__bridge NSString *)kCVPixelBufferIOSurfacePropertiesKey: @{}},
                &buffer) != kCVReturnSuccess) return 0;
        if (CVPixelBufferLockBaseAddress(buffer, 0) != kCVReturnSuccess) {
            CVPixelBufferRelease(buffer);
            return 0;
        }
        uint8_t *base = CVPixelBufferGetBaseAddress(buffer);
        size_t row = CVPixelBufferGetBytesPerRow(buffer);
        for (int y = 0; y < 32; y++) for (int x = 0; x < 32; x++) {
            uint8_t *p = base + y * row + x * 4;
            p[0] = ((x ^ y) & 1) ? 255 : 0;
            p[1] = 0;
            p[2] = 255 - p[0];
            p[3] = 255;
        }
        CVPixelBufferUnlockBaseAddress(buffer, 0);
        NSData *data = PACShareJPEGQuality(PACShareImageContext(), buffer, 1.0);
        CVPixelBufferRelease(buffer);
        if (!data.length || data.length > (NSUInteger)capacity) return 0;
        memcpy(output, data.bytes, data.length);
        return (int)data.length;
    }
}

int pac_share_graphic_session(void) {
    SessionAttributeBits attributes = 0;
    return SessionGetInfo(callerSecuritySession, NULL, &attributes) == errSessionSuccess &&
           (attributes & sessionHasGraphicAccess) != 0;
}

// This user's session is the one on the console. A locked screen still counts: ScreenCaptureKit
// captures the lock screen and posted keys reach its password field, so a trusted controller
// can unlock the Mac remotely. A fast user switch or a logout does not count.
static BOOL sessionOnConsole(NSDictionary *session) {
    return [session[(__bridge id)kCGSessionOnConsoleKey] boolValue] &&
           [session[(__bridge id)kCGSessionLoginDoneKey] boolValue] &&
           [session[(__bridge id)kCGSessionUserIDKey] unsignedIntValue] == geteuid() &&
           CGMainDisplayID() != kCGNullDirectDisplay;
}

static BOOL desktopAvailable(void) {
    return sessionOnConsole(CFBridgingRelease(CGSessionCopyCurrentDictionary()));
}

static BOOL desktopLocked(void) {
    NSDictionary *session = CFBridgingRelease(CGSessionCopyCurrentDictionary());
    return [session[@"CGSSessionScreenIsLocked"] boolValue];
}

// Only an explicitly approved live session can work on the lock screen.
int pac_agent_desktop_unlocked(void) {
    @autoreleasepool {
        NSDictionary *session = CFBridgingRelease(CGSessionCopyCurrentDictionary());
        return sessionOnConsole(session) && ![session[@"CGSSessionScreenIsLocked"] boolValue];
    }
}

static BOOL displayAwake(void) {
    CGDirectDisplayID main = CGMainDisplayID();
    return main != kCGNullDirectDisplay && !CGDisplayIsAsleep(main) && CGDisplayIsActive(main);
}

// A passive probe. Never wake a display or advertise another console user's session.
const char *pac_desktop_state(void) {
    @autoreleasepool {
        NSDictionary *session = CFBridgingRelease(CGSessionCopyCurrentDictionary());
        if (!sessionOnConsole(session)) return "unavailable";
        if (CGDisplayIsAsleep(CGMainDisplayID())) return "asleep";
        if (!displayAwake()) return "unavailable";
        return [session[@"CGSSessionScreenIsLocked"] boolValue] ? "locked" : "unlocked";
    }
}

// Turn the displays on, as a local key press would. Returns once the main display is awake.
static BOOL wakeDisplays(NSTimeInterval timeout) {
    IOPMAssertionID activity = kIOPMNullAssertionID;
    IOPMAssertionDeclareUserActivity(CFSTR("PAC screen sharing"), kIOPMUserActiveLocal, &activity);
    NSTimeInterval until = NSProcessInfo.processInfo.systemUptime + timeout;
    while (!displayAwake() && NSProcessInfo.processInfo.systemUptime < until) {
        [NSThread sleepForTimeInterval:0.1];
    }
    if (activity != kIOPMNullAssertionID) IOPMAssertionRelease(activity);
    return displayAwake();
}

// A sleeping Mac can report no active displays until we declare user activity.
// Keep screen info and Agent commands passive, including on the lock screen.
int pac_share_display_asleep(void) {
    return CGDisplayIsAsleep(CGMainDisplayID());
}

void pac_share_wake_display(void) {
    @autoreleasepool {
        if (pac_share_graphic_session() && desktopAvailable() && CGPreflightScreenCaptureAccess()) {
            wakeDisplays(3);
        }
    }
}

// AppKit can post a parameter notification on a Space change without changing any
// display coordinates. Keep the original capture and input mapping in that case.
static NSArray *displayLayout(void) {
    NSMutableArray *layout = [NSMutableArray array];
    for (NSScreen *screen in NSScreen.screens) {
        NSNumber *display = screen.deviceDescription[@"NSScreenNumber"] ?: @(kCGNullDirectDisplay);
        [layout addObject:@[display, [NSValue valueWithRect:screen.frame], @(screen.backingScaleFactor)]];
    }
    return layout;
}

@interface PACShareButton : NSButton
@end

// One encoded frame waiting for the local approval to complete.
@interface PACShareEncodedFrame : NSObject
@property(nonatomic, strong) NSData *data;
@property(nonatomic) int width, height, key, codec;
@property(nonatomic) int64_t captureMs, encodeUs;
@property(nonatomic) uint64_t seq;
@end

@implementation PACShareEncodedFrame
@end

static void PACDeliverFrame(uintptr_t handle, PACShareEncodedFrame *f) {
    pac_share_frame(handle, (void *)f.data.bytes, (int)f.data.length, f.codec, f.width, f.height, f.key, f.captureMs, f.encodeUs, f.seq);
}

static OSType PACSharePixelFormat(pac_share_config c) {
    if (!pac_share_capture_yuv(c)) return kCVPixelFormatType_32BGRA;
    return pac_share_capture_hdr(c) ? kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange
                                    : kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange;
}

@implementation PACShareButton
- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }
@end

API_AVAILABLE(macos(12.3))
@interface PACScreenShare : NSObject <SCStreamOutput, SCStreamDelegate, NSWindowDelegate, NSMenuDelegate>
@property(nonatomic) uintptr_t handle;
@property(nonatomic, copy) NSString *peer;
@property(nonatomic) BOOL offersControl;
@property(nonatomic) BOOL bound;
@property(nonatomic) BOOL storeUnavailable;
@property(nonatomic) BOOL trusted;
@property(nonatomic) BOOL rememberOnReady;
@property(nonatomic, strong) NSButton *rememberBox;
@property(nonatomic, strong) NSButton *audioBox;
@property(nonatomic) BOOL audioCapable;
@property(nonatomic) BOOL audioAllowed;
@property(nonatomic) BOOL microphoneCapable;
@property(nonatomic, strong) NSButton *microphoneBox;
@property(nonatomic, strong) NSPopUpButton *microphoneChoice;
@property(nonatomic, strong) NSButton *controlButton;
@property(nonatomic, strong) NSButton *viewButton;
@property(nonatomic, strong) NSButton *privacyBox;
@property(nonatomic, strong) NSTextField *privacyHint;
@property(nonatomic, strong) NSPopUpButton *privacyChoice;
@property(nonatomic, strong) NSOpenPanel *privacyPicker;
@property(nonatomic, strong) NSImage *privacyPicture;
@property(nonatomic) BOOL privacyLoading;
@property(nonatomic) BOOL privacyRequested;
@property(nonatomic, strong) PACPrivacyPanel *privacyPanel;
@property(nonatomic, strong) NSTimer *privacyTimer;
@property(nonatomic) BOOL remotePrivacyOffered; // this controller can be allowed to open the cover
@property(nonatomic) BOOL remotePrivacy;        // and the owner of this Mac did allow it
@property(nonatomic) BOOL privacyRemote;        // the cover shown now was opened by the controller
@property(nonatomic) NSTimeInterval privacySettle;
@property(nonatomic, strong) NSButton *remotePrivacyBox;
@property(nonatomic, strong) id<PACMicSink> microphone;
@property(nonatomic, copy) NSString *microphoneName;
@property(nonatomic) BOOL microphoneFailed;
@property(nonatomic) BOOL askAudio;
@property(nonatomic) NSTimeInterval nextPromptUntil;
@property(nonatomic) BOOL promptFailed;
@property(nonatomic) NSTimeInterval checkGrantAt;
@property(nonatomic) BOOL control;
@property(nonatomic) BOOL accepted;
@property(nonatomic) BOOL ready;
@property(nonatomic) BOOL stopped;
@property(nonatomic, copy) NSArray *originalLayout;
@property(nonatomic, copy) NSString *failure;
@property(nonatomic) NSTimeInterval deadline;
@property(nonatomic, strong) NSPanel *panel; // the consent request only
// The menu bar always provides the controls, including during local privacy mode.
@property(nonatomic, strong) NSStatusItem *statusItem;
@property(nonatomic, strong) SCStream *stream;
// config is what the session wants; captured is what ScreenCaptureKit is set to.
@property(nonatomic) pac_share_config config;
@property(nonatomic) pac_share_config captured;
@property(nonatomic) CGSize capturedSize;
@property(nonatomic) uint64_t capturedSince; // mach time the capture change was requested
@property(nonatomic) BOOL reconfiguring;
@property(nonatomic) uint64_t keyframeSeen;
@property(nonatomic, strong) id<PACShareEncoder> encoder;
@property(nonatomic, strong) PACShareEncodedFrame *pendingFrame;
@property(nonatomic, strong) dispatch_queue_t frameQueue;
@property(nonatomic, strong) dispatch_queue_t audioQueue;
@property(nonatomic) uint64_t audioOutputID; // touched only on audioQueue
@property(nonatomic, strong) NSTimer *timer;
// Keeps the displays on while the session is shared; a view-only session posts no input.
@property(nonatomic) IOPMAssertionID awake;
@end

@interface PACScreenShare () {
    // The most recent complete buffer, retained: re-encoded when only the quality changes or
    // when a capture change completes on a static screen that produces no new samples.
    CVPixelBufferRef _latestBuffer;
    uint64_t _latestShown;
    // H.264 only: bumps on each new captured sample; a static screen is re-encoded a few times
    // after it settles so the picture sharpens (the rate control spent few bits while it moved).
    uint64_t _sampleGeneration;
    BOOL _latestEncoded;
    BOOL _retryLatest;
    BOOL _openingH264;
    int _refinements;    // detail passes that produced a frame for this sample
    int _refineAttempts; // including the ones the encoder dropped
    int _keyframeRetries; // since the last keyframe that went out
    int _restarts; // capture restarts since the last sample
    BOOL _wakingDisplay; // main queue, until the same display is available again
}
@end

@implementation PACScreenShare

- (void)dealloc {
    if (_latestBuffer) CVPixelBufferRelease(_latestBuffer);
}

- (void)end:(NSString *)reason {
    NSAssert(NSThread.isMainThread, @"session changes occur on main");
    @synchronized (self) {
        if (_stopped) return;
        _stopped = YES;
        [_privacyTimer invalidate];
        _privacyTimer = nil;
        _privacyRequested = NO;
        // Release remote input before removing the local cover.
        pac_share_stopped(_handle);
        [_privacyPanel orderOut:nil];
        _privacyPanel = nil;
        atomic_store(&pac_privacy_active, 0);
        _privacyPicture = nil;
        _privacyChoice = nil;
        [_microphone close];
        _microphone = nil;
        _pendingFrame = nil;
        if (_latestBuffer) { CVPixelBufferRelease(_latestBuffer); _latestBuffer = NULL; }
        _failure = reason;
    }
    [_stream stopCaptureWithCompletionHandler:nil];
    [_privacyPicker cancel:nil];
    _privacyPicker = nil;
    [_timer invalidate];
    if (_awake != kIOPMNullAssertionID) {
        IOPMAssertionRelease(_awake);
        _awake = kIOPMNullAssertionID;
    }
    [_panel orderOut:nil];
    if (_statusItem) {
        [_statusItem.menu cancelTrackingWithoutAnimation];
        [NSStatusBar.systemStatusBar removeStatusItem:_statusItem];
        _statusItem = nil;
    }
    [NSApp stop:nil];
    // stop: takes effect after the next event, including when called from a timer.
    [NSApp postEvent:[NSEvent otherEventWithType:NSEventTypeApplicationDefined location:NSZeroPoint
        modifierFlags:0 timestamp:0 windowNumber:0 context:nil subtype:0 data1:0 data2:0] atStart:NO];
}

- (void)reject:(id)sender { [self end:PACShareText(@"这台 Mac 已拒绝屏幕共享。")]; }
- (void)stop:(id)sender { [self end:nil]; }

// Reuse the before-input, single-use prompt available to protocol 2 on macOS
// 13+. Neither trust nor any sound grant can select the local cover.
- (NSScreen *)privacyScreen { return _audioCapable ? [self coverableScreen] : nil; }

- (NSScreen *)coverableScreen {
    if (!_offersControl || !_config.control || !pac_agent_desktop_unlocked() ||
        IsSecureEventInputEnabled()) return nil;
    return PACPrivacyDisplay(_config.display);
}

- (void)privacyChoiceChanged:(id)sender {
    _viewButton.enabled = _privacyBox.state != NSControlStateValueOn;
    _privacyChoice.enabled = !_viewButton.enabled && !_privacyLoading;
    if (_viewButton.enabled) {
        _privacyPicture = nil;
        _privacyHint.stringValue = PACPrivacyHint;
        [_privacyChoice selectItemAtIndex:0];
        _privacyChoice.lastItem.title = PACShareText(@"选择本机图片…");
    }
    _privacyHint.textColor = _viewButton.enabled ? NSColor.secondaryLabelColor : NSColor.labelColor;
}

- (void)finishPrivacyPicture:(NSImage *)picture {
    _privacyLoading = NO;
    if (_stopped || _accepted || !_privacyChoice) return;
    _privacyPicture = picture;
    _privacyBox.enabled = YES;
    [_privacyChoice selectItemAtIndex:picture ? 1 : 0];
    _privacyChoice.lastItem.title = picture ? PACShareText(@"已选图片 · 更换…") : PACShareText(@"选择本机图片…");
    _privacyHint.stringValue = picture ?
        PACShareText(@"背景仅本次使用，通知和系统弹窗仍可见。按住 Esc 可停止共享。\n按住本机 Shift 键并点「允许查看和控制」。") : PACPrivacyHint;
    [self privacyChoiceChanged:nil];
    [self microphoneChoiceChanged:nil];
}

- (void)choosePrivacyPicture:(id)sender {
    if (_accepted || _stopped || _privacyPicker || _privacyLoading || !_panel ||
        !_privacyChoice.enabled || _privacyBox.state != NSControlStateValueOn) return;
    if (_privacyChoice.indexOfSelectedItem == 0) {
        [self finishPrivacyPicture:nil];
        return;
    }
    NSOpenPanel *picker = NSOpenPanel.openPanel;
    _privacyPicker = picker;
    picker.title = PACShareText(@"选择本机隐私屏背景");
    picker.message = PACShareText(@"仅本次共享使用，不发送给控制端。请选择不超过 16 MB、4000 万像素的 PNG 或 JPEG 图片。");
    picker.allowsMultipleSelection = NO;
    picker.canChooseDirectories = NO;
    picker.resolvesAliases = NO;
    picker.allowedContentTypes = @[UTTypePNG, UTTypeJPEG];
    __weak PACScreenShare *weakSelf = self;
    [picker beginSheetModalForWindow:_panel completionHandler:^(NSModalResponse response) {
        PACScreenShare *session = weakSelf;
        NSURL *url = response == NSModalResponseOK ? session.privacyPicker.URL : nil;
        session.privacyPicker = nil;
        if (!session || session.stopped || session.accepted) return;
        if (!url) {
            [session finishPrivacyPicture:session.privacyPicture];
            return;
        }
        session.privacyLoading = YES;
        session.privacyBox.enabled = session.privacyChoice.enabled = session.controlButton.enabled = NO;
        session.privacyChoice.lastItem.title = PACShareText(@"读取中…");
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            @autoreleasepool {
                BOOL scoped = [url startAccessingSecurityScopedResource];
                NSImage *picture = PACPrivacyReadImage(url);
                if (scoped) [url stopAccessingSecurityScopedResource];
                dispatch_async(dispatch_get_main_queue(), ^{
                    PACScreenShare *owner = weakSelf;
                    if (!owner.privacyLoading || owner.stopped || owner.accepted) return;
                    [owner finishPrivacyPicture:picture];
                    if (!picture) {
                        owner.privacyHint.stringValue = PACShareText(@"图片不可用，已恢复深色背景。通知和系统弹窗仍可见。\n按住本机 Shift 键并点「允许查看和控制」。按住 Esc 可停止共享。");
                        owner.privacyHint.textColor = NSColor.systemRedColor;
                    }
                });
            }
        });
    }];
}

// Whether the owner newly allows this controller to open the cover later.
- (BOOL)allowsRemotePrivacy:(BOOL)control {
    return control && !_remotePrivacy && _remotePrivacyBox.state == NSControlStateValueOn;
}

- (BOOL)confirmPrivacy:(BOOL)control {
    _privacyRequested = NO;
    BOOL now = _privacyBox.state == NSControlStateValueOn;
    if (!_privacyBox || (!now && ![self allowsRemotePrivacy:control])) return YES;
    if (_accepted || _ready || _stopped || !control || (_trusted && !_askAudio) || ![self privacyScreen] ||
        (_bound && pac_share_revoked(_handle))) {
        [self end:PACShareText(@"本机隐私屏不可用，共享已取消。")];
        return NO;
    }
    if (!PACPrivacyShiftHeld()) {
        _privacyHint.textColor = NSColor.systemRedColor;
        return NO;
    }
    _privacyRequested = now;
    return YES;
}

- (BOOL)privacyIntact {
    NSScreen *screen = _privacyRemote ? [self coverableScreen] : [self privacyScreen];
    return screen && _control && _privacyPanel.visible && NSEqualRects(_privacyPanel.frame, screen.frame) &&
        [_originalLayout isEqualToArray:displayLayout()];
}

- (BOOL)privacyVisible {
    return _privacyPanel.isOnActiveSpace && (_privacyPanel.occlusionState & NSWindowOcclusionStateVisible);
}

- (void)privacyContextChanged:(NSNotification *)note {
    if (_privacyPanel) [self end:PACShareText(@"本机隐私屏已退出，屏幕共享已停止。")];
}

- (void)checkPrivacy {
    if (!_privacyPanel || _stopped) return;
    if (pac_share_cancelled(_handle) || (CGEventSourceKeyState(kCGEventSourceStateHIDSystemState, kVK_Escape) &&
            !pac_share_remote_escape(_handle))) {
        [self end:nil];
    } else if (IsSecureEventInputEnabled() || !_privacyPanel.visible || (_ready && ![self privacyVisible] &&
            NSProcessInfo.processInfo.systemUptime >= _privacySettle)) {
        [self privacyContextChanged:nil];
    }
}

- (PACPrivacyPanel *)newPrivacyPanel:(NSRect)frame {
    return [[PACPrivacyPanel alloc] initWithFrame:frame];
}

- (BOOL)presentPrivacy {
    if (!_privacyRequested) return NO;
    _privacyRequested = NO;
    NSScreen *screen = [self privacyScreen];
    if (!screen || !_control || !_accepted || _ready || _stopped || pac_share_cancelled(_handle)) return NO;
    return [self coverScreen:screen];
}

- (BOOL)coverScreen:(NSScreen *)screen {
    _privacyPanel = [self newPrivacyPanel:screen.frame];
    atomic_store(&pac_privacy_active, 1);
    [_privacyPanel setLocalPicture:_privacyPicture];
    _privacyPicture = nil;
    [_privacyPanel orderFront:nil];
    if (![self privacyIntact]) return NO;
    [NSWorkspace.sharedWorkspace.notificationCenter addObserver:self selector:@selector(privacyContextChanged:)
        name:NSWorkspaceActiveSpaceDidChangeNotification object:nil];
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(privacyContextChanged:)
        name:NSApplicationDidHideNotification object:NSApp];
    // Continue offering a local escape while the menu is tracking, even when
    // the session is waiting for the first ScreenCaptureKit frame.
    __weak typeof(self) weak = self;
    _privacyTimer = [NSTimer timerWithTimeInterval:0.05 repeats:YES block:^(NSTimer *timer) {
        [weak checkPrivacy];
    }];
    [NSRunLoop.mainRunLoop addTimer:_privacyTimer forMode:NSRunLoopCommonModes];
    if (_timer) [NSRunLoop.mainRunLoop addTimer:_timer forMode:NSRunLoopCommonModes];
    [self refreshSharing];
    return YES;
}

- (void)dropCover {
    [_privacyTimer invalidate];
    _privacyTimer = nil;
    [NSWorkspace.sharedWorkspace.notificationCenter removeObserver:self
        name:NSWorkspaceActiveSpaceDidChangeNotification object:nil];
    [NSNotificationCenter.defaultCenter removeObserver:self name:NSApplicationDidHideNotification object:NSApp];
    [_privacyPanel orderOut:nil];
    _privacyPanel = nil;
    _privacyRemote = NO;
    atomic_store(&pac_privacy_active, 0);
    [self refreshSharing];
}

- (void)privacyFailed:(const char *)reason {
    if (_privacyRemote) [self dropCover];
    pac_share_privacy_state(_handle, 0, (char *)reason);
}

// The controller can only open and close its own cover, and only where the owner of this Mac
// allowed it. Once the cover is up it fails closed like the local one: losing it ends the session.
- (void)setRemoteCover:(BOOL)on {
    if (!on) {
        if (_privacyRemote) [self dropCover];
        pac_share_privacy_state(_handle, _privacyPanel != nil, NULL);
        return;
    }
    if (_privacyPanel) { pac_share_privacy_state(_handle, 1, NULL); return; }
    NSScreen *screen = _remotePrivacy && _ready && _control && !_config.window ? [self coverableScreen] : nil;
    if (!screen) { [self privacyFailed:"unavailable"]; return; }
    _privacyRemote = YES;
    // Window server reports the new window as visible a moment later.
    _privacySettle = NSProcessInfo.processInfo.systemUptime + 1;
    if (![self coverScreen:screen]) { [self privacyFailed:"failed"]; return; }
    PACPrivacyPanel *panel = _privacyPanel;
    [SCShareableContent getShareableContentExcludingDesktopWindows:NO onScreenWindowsOnly:YES
        completionHandler:^(SCShareableContent *content, NSError *error) {
            dispatch_async(dispatch_get_main_queue(), ^{ [self excludeCover:panel content:content error:error]; });
        }];
}

- (void)excludeCover:(PACPrivacyPanel *)panel content:(SCShareableContent *)content error:(NSError *)error {
    if (_stopped || panel != _privacyPanel) return;
    SCDisplay *display = [self selectedDisplay:content config:self.config];
    SCWindow *cover = [panel excludedWindow:content.windows];
    SCStream *stream = _stream;
    if (error || !stream || !display || !cover || content.displays.count != 1 || ![self privacyIntact]) {
        [self privacyFailed:"failed"];
        return;
    }
    SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display excludingWindows:@[cover]];
    [stream updateContentFilter:filter completionHandler:^(NSError *filterError) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if (self.stopped || panel != self.privacyPanel) return;
            if (filterError) [self privacyFailed:"failed"];
            else pac_share_privacy_state(self.handle, 1, NULL);
        });
    }];
}

// Only ever takes the permission away, so it is safe in a menu the controller can click.
- (void)revokeRemotePrivacy:(id)sender {
    if (_stopped || !_remotePrivacy) return;
    pac_share_privacy_remember(_handle, 0);
    _remotePrivacy = NO;
    if (_privacyRemote) [self dropCover];
    if (_ready) pac_share_privacy_permission(_handle, 0);
    [self refreshSharing];
}

- (BOOL)canScheduleAudioPrompt {
    return !_stopped && _ready && _trusted && _control && _audioCapable &&
        (!_audioAllowed || (_microphoneCapable && !_microphone) || [self privacyScreen]);
}

// This menu can be operated remotely. It may request a future prompt, never grant permission.
- (void)toggleAudioPrompt:(id)sender {
    if (![self canScheduleAudioPrompt]) return;
    NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
    BOOL ask = _nextPromptUntil <= now;
    _promptFailed = !pac_share_audio_prompt(_handle, ask);
    if (!_promptFailed) _nextPromptUntil = ask ? now + 300 : 0;
    [self refreshSharing];
}

- (void)revokeAudio:(id)sender {
    @synchronized (self) {
        if (_stopped || !_audioAllowed) return;
        _audioAllowed = NO;
        _config.audio_id = 0;
        if (_ready) pac_share_audio_permission(_handle, 0);
    }
    [self refreshSharing];
    [self reconcile];
}

- (void)revokeMicrophone:(id)sender {
    if (_stopped || !_microphone) return;
    [_microphone close];
    _microphone = nil;
    _microphoneName = nil;
    @synchronized (self) { _config.microphone_id = 0; }
    if (_ready) pac_share_microphone_permission(_handle, 0);
    [self refreshSharing];
}

- (NSArray<PACMicRoute *> *)microphoneOutputs { return PACMicOutputs(); }

- (id<PACMicSink>)openMicrophoneOutput:(PACMicRoute *)route {
    PACMicPlayer *player = [PACMicPlayer new];
    __weak typeof(self) weak = self;
    if (![player prepare:route revoked:^{ [weak revokeMicrophone:nil]; }]) {
        [player close];
        return nil;
    }
    return player;
}

- (void)microphoneChoiceChanged:(id)sender {
    BOOL checked = _microphoneBox.state == NSControlStateValueOn;
    _microphoneChoice.enabled = checked;
    _controlButton.enabled = !_privacyLoading && (!checked || _microphoneChoice.selectedItem.representedObject != nil);
}

// Called only from the local pre-input consent panel. No remotely supplied route
// name or default device is ever eligible for playback.
- (void)acceptMicrophone:(BOOL)control {
    PACMicRoute *route = _microphoneChoice.selectedItem.representedObject;
    if (control && _offersControl && _microphoneCapable && (!_trusted || _askAudio) &&
        _microphoneBox.state == NSControlStateValueOn && route) {
        _microphone = [self openMicrophoneOutput:route];
        _microphoneName = _microphone ? route.name : nil;
        _microphoneFailed = !_microphone;
    }
    _microphoneBox = nil;
    _microphoneChoice = nil;
    _controlButton = nil;
}

- (void)playMicrophone:(NSData *)pcm epoch:(uint64_t)epoch {
    if (_stopped || !_microphone || !_control || !_ready || !epoch ||
        epoch != _config.microphone_id || pcm.length != PACMicBytes) return;
    if (pac_share_cancelled(_handle) || desktopLocked() || ![_microphone play:pcm]) [self revokeMicrophone:nil];
}

- (void)grantChanged:(NSNotification *)note {
    if (!_stopped && _bound && pac_share_revoked(_handle)) [self end:PACShareText(@"这台 Mac 已撤销此控制端的授权。")];
}
- (void)desktopChanged:(NSNotification *)note { [self end:PACShareText(@"这台 Mac 的桌面状态已改变，共享已停止。")]; }
// Locking mid-session keeps a shared session going (the controller sees the lock screen and can
// type the password); a consent nobody can see or click any more is withdrawn.
- (void)screenLocked:(NSNotification *)note {
    if (_privacyPanel) [self privacyContextChanged:note];
    else if (!_accepted) [self end:PACShareText(@"这台 Mac 已锁定，共享请求已取消。")];
    else {
        [self revokeMicrophone:nil];
        [self revokeAudio:nil];
    }
}
- (BOOL)canWakeDisplay {
    return !_stopped && _accepted && !_privacyPanel && !_config.window && desktopAvailable() &&
        CGPreflightScreenCaptureAccess() && !pac_share_cancelled(_handle) &&
        (!_bound || !pac_share_revoked(_handle));
}

// The displays went to sleep (lid, hot corner, pmset): turn them back on while shared.
- (void)screensSlept:(NSNotification *)note {
    if (_privacyPanel) { [self privacyContextChanged:note]; return; }
    if (!_accepted) { [self end:PACShareText(@"这台 Mac 的显示器已休眠，共享请求已取消。")]; return; }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 500 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        if ([self canWakeDisplay] && pac_share_display_asleep()) wakeDisplays(0);
    });
}
- (void)screenParametersChanged:(NSNotification *)note {
    if (_privacyPanel) { [self privacyContextChanged:note]; return; }
    if (pac_layout_expected() && _accepted && desktopAvailable()) {
        _originalLayout = displayLayout(); // PAC's own virtual display
        return;
    }
    if (!desktopAvailable() || ![_originalLayout isEqualToArray:displayLayout()]) [self desktopChanged:note];
}
- (BOOL)windowShouldClose:(NSWindow *)sender {
    [self end:_accepted ? nil : PACShareText(@"这台 Mac 已取消屏幕共享。")];
    return NO;
}

- (BOOL)isMainDisplay {
    CGDirectDisplayID requested;
    @synchronized (self) { requested = _config.display; }
    return requested == 0 || requested == CGMainDisplayID();
}

// The app that owns the only window shared, or nil when the session shares a display.
- (NSString *)sharedWindowName {
    CGWindowID window;
    @synchronized (self) { window = _config.window; }
    if (!window) return nil;
    NSArray *info = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionIncludingWindow, window));
    NSString *owner = [info.firstObject[(__bridge id)kCGWindowOwnerName] description];
    return owner.length ? owner : PACShareText(@"一个");
}

- (NSString *)requestedDisplayName {
    NSString *window = [self sharedWindowName];
    if (window) return [NSString stringWithFormat:PACShareText(@"「%@」窗口"), window];
    return [self isMainDisplay] ? PACShareText(@"主屏幕") : PACShareText(@"副屏幕");
}

- (NSString *)sharedDisplayTitle {
    NSString *window = [self sharedWindowName];
    if (window) return [NSString stringWithFormat:PACShareText(@"正在共享「%@」窗口"), window];
    CGDirectDisplayID active;
    @synchronized (self) { active = _stream ? _captured.display : _config.display; }
    return (active == 0 || active == CGMainDisplayID()) ? PACShareText(@"正在共享主显示器") : PACShareText(@"正在共享副显示器");
}

// The cloud computer's name, without the connection path or controller ID the consent panel shows.
- (NSString *)peerName {
    NSString *name = [_peer componentsSeparatedByString:@" · "].firstObject;
    return name.length ? name : @"PAC";
}

- (NSString *)sharedDetail {
    NSString *sound = @"";
    @synchronized (self) {
        if (_audioAllowed) sound = _config.audio_id ? PACShareText(@" · 正在共享系统声音") : PACShareText(@" · 已允许本次共享系统声音");
    }
    return [NSString stringWithFormat:@"%@ · %@%@", [self peerName], _control ? PACShareText(@"可使用键盘和鼠标") : PACShareText(@"仅查看"), sound];
}

- (NSButton *)button:(NSString *)title action:(SEL)action {
    return [PACShareButton buttonWithTitle:title target:self action:action];
}

- (NSPanel *)buildConsentPanel {
    BOOL offerAudio = _audioCapable && _offersControl && (!_trusted || _askAudio);
    BOOL offerPrivacy = offerAudio && !_config.window && [self privacyScreen] != nil;
    NSArray<PACMicRoute *> *outputs = offerAudio && _microphoneCapable ? [self microphoneOutputs] : nil;
    CGFloat height = (!_trusted && (_bound || _storeUnavailable) ? 155 : 120) +
        (offerAudio ? 36 : 0) + (outputs.count ? 80 : 0) + (offerPrivacy ? 88 : 0) + (offerPrivacy && _remotePrivacyOffered ? 32 : 0);
    CGFloat width = PACShareLabels.count ? 600 : 450;
    NSPanel *panel = [[NSPanel alloc] initWithContentRect:NSMakeRect(0, 0, width, height)
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable backing:NSBackingStoreBuffered defer:NO];
    panel.delegate = self;
    panel.releasedWhenClosed = NO;
    panel.hidesOnDeactivate = NO;
    panel.floatingPanel = YES;
    panel.level = NSStatusWindowLevel;
    panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;
    panel.title = _askAudio ? PACShareText(@"PAC · 确认本次共享权限") : PACShareText(@"PAC · 屏幕共享请求");
    NSTextField *label = [NSTextField wrappingLabelWithString:
        [NSString stringWithFormat:_offersControl ? PACShareText(@"云电脑「%@」请求查看并控制这台 Mac 的%@。") :
            PACShareText(@"云电脑「%@」请求查看这台 Mac 的%@。"), _peer, [self requestedDisplayName]]];
    label.preferredMaxLayoutWidth = width - 28;
    NSButton *reject = [self button:PACShareText(@"拒绝") action:@selector(reject:)];
    reject.keyEquivalent = @"\e";
    _viewButton = [self button:PACShareText(@"仅允许查看") action:@selector(acceptView:)];
    NSMutableArray *buttons = [NSMutableArray arrayWithObjects:reject, _viewButton, nil];
    if (_offersControl) {
        _controlButton = [self button:PACShareText(@"允许查看和控制") action:@selector(acceptControl:)];
        [buttons addObject:_controlButton];
    }
    NSStackView *row = [NSStackView stackViewWithViews:buttons];
    NSMutableArray *fields = [NSMutableArray arrayWithObject:label];
    if (_bound && !_trusted) {
        _rememberBox = [NSButton checkboxWithTitle:PACShareText(@"记住此控制端的屏幕查看与控制权限") target:nil action:nil];
        // Trusting this controller is the default; unticking keeps confirming each time.
        _rememberBox.state = NSControlStateValueOn;
        [fields addObject:_rememberBox];
    }
    if (_storeUnavailable && !_trusted) {
        [fields addObject:[NSTextField wrappingLabelWithString:PACShareText(@"这台 Mac 无法保存控制端授权，本次需要确认。")]];
    }
    _audioBox = nil;
    if (offerAudio) {
        _audioBox = [NSButton checkboxWithTitle:PACShareText(@"仅此次允许共享系统声音（不含麦克风）") target:nil action:nil];
        _audioBox.state = NSControlStateValueOff;
        [fields addObject:_audioBox];
    }
    _microphoneBox = nil;
    _microphoneChoice = nil;
    if (outputs.count) {
        _microphoneBox = [NSButton checkboxWithTitle:PACShareText(@"仅此次允许播放控制端麦克风（所选设备会发声）")
            target:self action:@selector(microphoneChoiceChanged:)];
        _microphoneBox.state = NSControlStateValueOff;
        _microphoneChoice = [[NSPopUpButton alloc] initWithFrame:NSZeroRect pullsDown:NO];
        _microphoneChoice.target = self;
        _microphoneChoice.action = @selector(microphoneChoiceChanged:);
        [_microphoneChoice addItemWithTitle:PACShareText(@"请选择本机音频输出设备…")];
        for (PACMicRoute *route in outputs) {
            NSString *title = route.name;
            for (int i = 2; [_microphoneChoice itemWithTitle:title]; i++)
                title = [NSString stringWithFormat:@"%@ (%d)", route.name, i];
            [_microphoneChoice addItemWithTitle:title];
            _microphoneChoice.lastItem.representedObject = route;
        }
        [_microphoneChoice selectItemAtIndex:0];
        [_microphoneChoice.widthAnchor constraintEqualToConstant:380].active = YES;
        [self microphoneChoiceChanged:nil];
        [fields addObject:_microphoneBox];
        [fields addObject:_microphoneChoice];
    }
    _privacyBox = nil;
    _privacyHint = nil;
    _privacyChoice = nil;
    _privacyPicture = nil;
    _remotePrivacyBox = nil;
    if (offerPrivacy) {
        _privacyBox = [NSButton checkboxWithTitle:PACShareText(@"仅此次开启本机隐私屏（遮挡普通窗口）")
            target:self action:@selector(privacyChoiceChanged:)];
        _privacyBox.state = NSControlStateValueOff;
        _privacyChoice = [[NSPopUpButton alloc] initWithFrame:NSZeroRect pullsDown:NO];
        [_privacyChoice addItemsWithTitles:@[PACShareText(@"深色背景"), PACShareText(@"选择本机图片…")]];
        [_privacyChoice setAccessibilityLabel:PACShareText(@"本机隐私屏背景")];
        _privacyChoice.target = self;
        _privacyChoice.action = @selector(choosePrivacyPicture:);
        [_privacyChoice.widthAnchor constraintEqualToConstant:PACShareLabels.count ? 180 : 142].active = YES;
        _privacyHint = [NSTextField wrappingLabelWithString:PACPrivacyHint];
        _privacyHint.font = [NSFont systemFontOfSize:NSFont.smallSystemFontSize];
        [_privacyHint.widthAnchor constraintEqualToConstant:width - 32].active = YES;
        [self privacyChoiceChanged:nil];
        [fields addObject:[NSStackView stackViewWithViews:@[_privacyBox, _privacyChoice]]];
        if (_remotePrivacyOffered) {
            _remotePrivacyBox = [NSButton checkboxWithTitle:PACShareText(@"允许此控制端以后远程开关隐私屏") target:nil action:nil];
            _remotePrivacyBox.state = _remotePrivacy ? NSControlStateValueOn : NSControlStateValueOff;
            [fields addObject:_remotePrivacyBox];
        }
        [fields addObject:_privacyHint];
    }
    [fields addObject:row];
    NSStackView *stack = [NSStackView stackViewWithViews:fields];
    stack.orientation = NSUserInterfaceLayoutOrientationVertical;
    stack.alignment = NSLayoutAttributeLeading;
    stack.spacing = 14;
    stack.translatesAutoresizingMaskIntoConstraints = NO;
    [panel.contentView addSubview:stack];
    [NSLayoutConstraint activateConstraints:@[
        [stack.leadingAnchor constraintEqualToAnchor:panel.contentView.leadingAnchor constant:14],
        [stack.trailingAnchor constraintLessThanOrEqualToAnchor:panel.contentView.trailingAnchor constant:-14],
        [stack.centerYAnchor constraintEqualToAnchor:panel.contentView.centerYAnchor]
    ]];
    // The translated permission text and the action row must both fit.
    NSSize content = stack.fittingSize;
    [panel setContentSize:NSMakeSize(MAX(width, ceil(content.width) + 28),
                                     MAX(height, ceil(content.height) + 28))];
    return panel;
}

- (void)presentConsent {
    [_panel orderOut:nil];
    _panel = [self buildConsentPanel];
    [_panel center];
    [NSApp activateIgnoringOtherApps:YES];
    [_panel makeKeyAndOrderFront:nil];
}

// After approval the consent panel goes away and the session shows as one menu bar icon;
// its menu says what is shared, with whom, and offers 停止共享.
- (void)presentSharing {
    [_panel orderOut:nil];
    _panel = nil;
    if (!_statusItem) {
        _statusItem = [NSStatusBar.systemStatusBar statusItemWithLength:NSVariableStatusItemLength];
        NSImage *icon = nil;
        for (NSString *name in @[@"rectangle.inset.filled.and.person.filled", @"display"]) {
            icon = [NSImage imageWithSystemSymbolName:name accessibilityDescription:PACShareText(@"PAC 屏幕共享")];
            if (icon) break;
        }
        if (icon) {
            icon = [icon imageWithSymbolConfiguration:
                [NSImageSymbolConfiguration configurationWithPointSize:14 weight:NSFontWeightMedium]];
            icon.template = YES;
            _statusItem.button.image = icon;
        } else {
            _statusItem.button.title = @"PAC";
        }
        NSMenu *menu = [[NSMenu alloc] initWithTitle:PACShareText(@"PAC 屏幕共享")];
        menu.autoenablesItems = NO;
        menu.delegate = self;
        _statusItem.menu = menu;
    }
    [self refreshSharing];
}

- (void)refreshSharing {
    if (!_statusItem) return;
    _statusItem.button.toolTip = [NSString stringWithFormat:@"PAC %@\n%@", [self sharedDisplayTitle], [self sharedDetail]];
    [self fillSharingMenu:_statusItem.menu];
}

- (void)fillSharingMenu:(NSMenu *)menu {
    [menu removeAllItems];
    NSMenuItem *title = [[NSMenuItem alloc] initWithTitle:[self sharedDisplayTitle] action:nil keyEquivalent:@""];
    title.attributedTitle = [[NSAttributedString alloc] initWithString:[self sharedDisplayTitle] attributes:@{
        NSFontAttributeName: [NSFont boldSystemFontOfSize:NSFont.systemFontSize],
        NSForegroundColorAttributeName: NSColor.labelColor}];
    title.enabled = NO;
    [menu addItem:title];
    NSMenuItem *detail = [[NSMenuItem alloc] initWithTitle:[self sharedDetail] action:nil keyEquivalent:@""];
    detail.attributedTitle = [[NSAttributedString alloc] initWithString:[self sharedDetail] attributes:@{
        NSFontAttributeName: [NSFont systemFontOfSize:NSFont.smallSystemFontSize],
        NSForegroundColorAttributeName: NSColor.secondaryLabelColor}];
    detail.enabled = NO;
    [menu addItem:detail];
    if (_privacyPanel) {
        NSMenuItem *privacy = [[NSMenuItem alloc] initWithTitle:PACShareText(@"本机隐私屏已开启 · 按住 Esc 停止共享")
            action:nil keyEquivalent:@""];
        privacy.enabled = NO;
        [menu addItem:privacy];
    }
    if (_microphone || _microphoneFailed) {
        NSString *text = _microphone ? [NSString stringWithFormat:@"%@ · %@",
            _config.microphone_id ? PACShareText(@"正在播放控制端麦克风") : PACShareText(@"已允许本次播放控制端麦克风"), _microphoneName]
            : PACShareText(@"本机音频输出不可用，未开启麦克风播放");
        NSMenuItem *output = [[NSMenuItem alloc] initWithTitle:text action:nil keyEquivalent:@""];
        output.enabled = NO;
        [menu addItem:output];
    }
    [menu addItem:NSMenuItem.separatorItem];
    if (_audioAllowed) {
        NSMenuItem *mute = [[NSMenuItem alloc] initWithTitle:PACShareText(@"撤销系统声音共享") action:@selector(revokeAudio:) keyEquivalent:@""];
        mute.target = self;
        [menu addItem:mute];
    }
    if (_microphone) {
        NSMenuItem *revoke = [[NSMenuItem alloc] initWithTitle:PACShareText(@"撤销控制端麦克风播放") action:@selector(revokeMicrophone:) keyEquivalent:@""];
        revoke.target = self;
        [menu addItem:revoke];
    }
    if (_remotePrivacy) {
        NSMenuItem *revoke = [[NSMenuItem alloc] initWithTitle:PACShareText(@"撤销远程开启隐私屏") action:@selector(revokeRemotePrivacy:) keyEquivalent:@""];
        revoke.target = self;
        [menu addItem:revoke];
    }
    if ([self canScheduleAudioPrompt]) {
        BOOL pending = _nextPromptUntil > NSProcessInfo.processInfo.systemUptime;
        BOOL privacy = [self privacyScreen] != nil;
        NSString *action = privacy ?
            (_microphoneCapable ? PACShareText(@"下次控制连接询问声音、麦克风与隐私屏") : PACShareText(@"下次控制连接询问声音与隐私屏")) :
            (_microphoneCapable ? PACShareText(@"下次控制连接询问声音与麦克风") : PACShareText(@"下次控制连接询问共享系统声音"));
        if (pending) action = PACShareText(@"取消下次控制连接的权限询问");
        NSMenuItem *ask = [[NSMenuItem alloc] initWithTitle:action action:@selector(toggleAudioPrompt:) keyEquivalent:@""];
        ask.target = self;
        [menu addItem:ask];
        NSString *hint = _promptFailed ? PACShareText(@"设置失败，请重试") : PACShareText(@"请在 5 分钟内断开再连，并在这台 Mac 上确认");
        NSMenuItem *note = [[NSMenuItem alloc] initWithTitle:hint action:nil keyEquivalent:@""];
        note.enabled = NO;
        [menu addItem:note];
    }
    NSMenuItem *stop = [[NSMenuItem alloc] initWithTitle:PACShareText(@"停止共享") action:@selector(stop:) keyEquivalent:@""];
    stop.target = self;
    [menu addItem:stop];
}

// The shared display can change mid-session; read it fresh each time the menu opens.
- (void)menuNeedsUpdate:(NSMenu *)menu { [self refreshSharing]; }

- (void)acceptView:(id)sender { [self accept:NO]; }
- (void)acceptControl:(id)sender { [self accept:YES]; }

- (void)accept:(BOOL)control {
    if (_accepted || _stopped || _privacyPicker || _privacyLoading) return;
    if (!desktopAvailable() || pac_share_cancelled(_handle)) {
        [self end:PACShareText(@"共享请求已失效。")];
        return;
    }
    if (![self confirmPrivacy:control]) return;
    if (!_privacyRequested) _privacyPicture = nil;
    if (control && _remotePrivacyBox) {
        BOOL allowed = _remotePrivacyBox.state == NSControlStateValueOn;
        if (allowed != _remotePrivacy && pac_share_privacy_remember(_handle, allowed)) _remotePrivacy = allowed;
        else if (!allowed) _remotePrivacy = NO;
    }
    _remotePrivacyBox = nil;
    _privacyChoice = nil;
    _viewButton = nil;
    _privacyBox = nil;
    _privacyHint = nil;
    _rememberOnReady = !_trusted && _bound && _rememberBox.state == NSControlStateValueOn;
    _audioAllowed = (!_trusted || _askAudio) && _audioCapable && _offersControl &&
        _audioBox.state == NSControlStateValueOn && !desktopLocked();
    _audioBox = nil;
    _accepted = YES;
    // The controller may have given up control while the panel was open.
    _control = control && _config.control;
    [self acceptMicrophone:_control && !desktopLocked()];
    _deadline = NSProcessInfo.processInfo.systemUptime + 45;
    IOPMAssertionCreateWithName(kIOPMAssertionTypePreventUserIdleDisplaySleep, kIOPMAssertionLevelOn,
        CFSTR("PAC screen sharing"), &_awake);
    [self presentSharing];
    if (!CGPreflightScreenCaptureAccess()) {
        [self end:PACShareText(@"屏幕录制权限未开启。请在这台 Mac 的 PAC 中查看可用的共享方式。")];
        return;
    }
    if (_control && !CGPreflightPostEventAccess() && !AXIsProcessTrusted()) {
        [self end:PACShareText(@"辅助功能权限未开启，当前无法使用远程键鼠。")];
        return;
    }
    if (_privacyRequested && ![self presentPrivacy]) {
        [self end:PACShareText(@"无法安全开启本机隐私屏，共享已取消。")];
        return;
    }
    [SCShareableContent getShareableContentExcludingDesktopWindows:NO onScreenWindowsOnly:YES
        completionHandler:^(SCShareableContent *content, NSError *error) {
            dispatch_async(dispatch_get_main_queue(), ^{
                if (self.stopped) return;
                if (error) { [self end:error.localizedDescription]; return; }
                [self startStream:content];
            });
        }];
}

- (SCDisplay *)selectedDisplay:(SCShareableContent *)content config:(pac_share_config)c {
    CGDirectDisplayID wanted = c.display ? c.display : CGMainDisplayID();
    for (SCDisplay *display in content.displays) {
        if (display.displayID == wanted && display.width > 0 && display.height > 0) return display;
    }
    return nil;
}

// Protocol 2 sends the encoded size; protocol 1 derives it from the display's points.
- (CGSize)frameSize:(SCDisplay *)display config:(pac_share_config)c {
    if (c.width > 0 && c.height > 0) return CGSizeMake(c.width, c.height);
    return PACShareFrameSize(display.width, display.height);
}

- (SCStreamConfiguration *)streamConfiguration:(CGSize)size config:(pac_share_config)c {
    SCStreamConfiguration *config = [SCStreamConfiguration new];
    config.width = size.width;
    config.height = size.height;
    config.showsCursor = c.shows_cursor != 0;
    config.pixelFormat = PACSharePixelFormat(c);
    if (pac_share_capture_hdr(c)) {
#if __MAC_OS_X_VERSION_MAX_ALLOWED >= 150000
        if (@available(macOS 15.0, *)) {
            config.captureDynamicRange = SCCaptureDynamicRangeHDRCanonicalDisplay;
            config.colorSpaceName = kCGColorSpaceITUR_2100_PQ;
        }
#endif
    } else if (pac_share_capture_yuv(c)) {
        config.colorMatrix = kCGDisplayStreamYCbCrMatrix_ITU_R_709_2;
    }
    config.minimumFrameInterval = CMTimeMake(1, pac_share_capture_fps(c));
    if (@available(macOS 13.0, *)) {
        @synchronized (self) {
            if (_audioAllowed && c.audio_id && _config.audio_id == c.audio_id) {
                config.capturesAudio = YES;
                config.excludesCurrentProcessAudio = YES;
                config.channelCount = 1;
                config.sampleRate = PACAudioSampleRate;
            }
        }
    }
    if (c.window) {
        // The frame is the window alone, so pointer input maps onto its frame without a shadow margin.
        if (@available(macOS 14.0, *)) config.ignoreShadowsSingleWindow = YES;
    }
    config.queueDepth = 3;
    return config;
}

// The only window shared, as ScreenCaptureKit lists it now.
- (SCWindow *)selectedWindow:(SCShareableContent *)content config:(pac_share_config)c {
    for (SCWindow *window in content.windows) {
        if (window.windowID == c.window && window.frame.size.width >= 2 && window.frame.size.height >= 2) return window;
    }
    return nil;
}

- (void)startStream:(SCShareableContent *)content {
    pac_share_config c = self.config;
    if (c.window) {
        SCWindow *window = [self selectedWindow:content config:c];
        if (!window) { [self end:PACShareText(@"要共享的窗口已关闭或不在当前桌面。")]; return; }
        SCContentFilter *filter = [[SCContentFilter alloc] initWithDesktopIndependentWindow:window];
        if (!filter || c.width <= 0 || c.height <= 0) { [self end:PACShareText(@"无法配置窗口采集，共享已取消。")]; return; }
        [self startFilter:filter size:CGSizeMake(c.width, c.height)];
        return;
    }
    SCDisplay *display = [self selectedDisplay:content config:c];
    if (!display && (_wakingDisplay || pac_layout_expected())) { [self recaptureDisplay]; return; }
    _wakingDisplay = NO;
    if (!display) {
        [self end:[self isMainDisplay] ? PACShareText(@"这台 Mac 的主显示器不可用。") : PACShareText(@"所选的显示器不可用。")];
        return;
    }
    NSArray<SCWindow *> *excluded = @[];
    if (_privacyPanel) {
        SCWindow *cover = [_privacyPanel excludedWindow:content.windows];
        if (!cover || ![self privacyIntact] || content.displays.count != 1) {
            [self end:PACShareText(@"无法确认本机隐私屏，共享已取消。")];
            return;
        }
        excluded = @[cover];
    }
    SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display excludingWindows:excluded];
    if (!filter) { [self end:PACShareText(@"无法配置屏幕采集，共享已取消。")]; return; }
    [self startFilter:filter size:[self frameSize:display config:c]];
}

- (void)startFilter:(SCContentFilter *)filter size:(CGSize)size {
    pac_share_config c = self.config;
    SCStreamConfiguration *config = [self streamConfiguration:size config:c];
    // A restart keeps the encoder: the client's decoder is in the middle of its stream.
    if (!_encoder) _encoder = PACShareEncoderFor(c.codec);
    if (!_encoder) {
        [self end:PACShareText(@"这台 Mac 不支持所选的画面编码。")];
        return;
    }
    @synchronized (self) {
        // After a restart the last picture may be of another display, size or pixel format.
        if (_latestBuffer && !pac_share_same_capture(c, _captured)) {
            CVPixelBufferRelease(_latestBuffer);
            _latestBuffer = NULL;
        }
        _captured = c;
        _capturedSize = size;
        _capturedSince = 0;
        _reconfiguring = NO;
    }
    if (!_frameQueue) _frameQueue = dispatch_queue_create("com.personalagentcomputer.pac-node.share.frames", DISPATCH_QUEUE_SERIAL);
    SCStream *stream = [[SCStream alloc] initWithFilter:filter configuration:config delegate:self];
    @synchronized (self) { _stream = stream; }
    NSError *error = nil;
    if (![_stream addStreamOutput:self type:SCStreamOutputTypeScreen sampleHandlerQueue:_frameQueue error:&error]) {
        [self end:error.localizedDescription ?: PACShareText(@"主屏幕采集未启动。")];
        return;
    }
    if (@available(macOS 13.0, *)) {
        if (_audioAllowed) {
            if (!_audioQueue) _audioQueue = dispatch_queue_create("com.personalagentcomputer.pac-node.share.audio", DISPATCH_QUEUE_SERIAL);
            else dispatch_async(_audioQueue, ^{ self.audioOutputID = c.audio_id; });
            if (![_stream addStreamOutput:self type:SCStreamOutputTypeAudio sampleHandlerQueue:_audioQueue error:&error]) {
                [self revokeAudio:nil];
            }
        }
    }
    [stream startCaptureWithCompletionHandler:^(NSError *startError) {
        if (startError) dispatch_async(dispatch_get_main_queue(), ^{ [self stream:stream failed:startError]; });
    }];
}

// Sleep can report both a stopped frame and a missing source, in either
// order. Ignore late signals once we have replaced the stream.
- (void)captureEnded:(SCStream *)stream recheck:(BOOL)recheck {
    if (_stopped || stream != _stream) return;
    if (pac_layout_expected()) {
        [self recaptureDisplay];
        return;
    }
    if ([self canWakeDisplay]) {
        if (pac_share_display_asleep()) {
            _wakingDisplay = YES;
            wakeDisplays(0);
            [self recaptureDisplay];
            return;
        }
        // On lock the stream can stop just before CoreGraphics reports sleep.
        // Recheck once before the 500 ms wake in screensSlept:.
        if (recheck && desktopLocked()) {
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 200 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
                [self captureEnded:stream recheck:NO];
            });
            return;
        }
    }
    [self end:PACShareText(@"这台 Mac 的屏幕已停止采集。")];
}

API_AVAILABLE(macos(12.3))
static BOOL missingCaptureSource(NSError *error) {
    return [error.domain isEqualToString:SCStreamErrorDomain] &&
        (error.code == SCStreamErrorNoCaptureSource || error.code == SCStreamErrorNoDisplayList);
}

// macOS drops a running capture when another process of the same app uses ScreenCaptureKit, as
// `screen snapshot` does. Nothing was revoked or closed, so capture again with the wanted config.
- (void)stream:(SCStream *)stream failed:(NSError *)error {
    if (_stopped || stream != _stream) return;
    if (missingCaptureSource(error)) { [self captureEnded:stream recheck:YES]; return; }
    if (![self captureInterrupted:error]) { [self end:error.localizedDescription ?: PACShareText(@"主屏幕采集已停止。")]; return; }
    @synchronized (self) { _stream = nil; } // late callbacks of the old stream no longer count
    [self restartCapture:error];
}

// Adding or removing a virtual display can take the captured display away for a moment.
- (BOOL)captureInterrupted:(NSError *)error {
    return pac_layout_expected() || [error.domain isEqualToString:SCStreamErrorDomain] &&
        error.code == SCStreamErrorFailedApplicationConnectionInterrupted;
}

- (void)restartCapture:(NSError *)cause {
    int64_t delay;
    @synchronized (self) { delay = pac_share_restart_delay_ms(_restarts++); }
    if (delay < 0) { [self end:cause.localizedDescription]; return; }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, delay * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        if (self.stopped) return;
        if (!CGPreflightScreenCaptureAccess()) { [self end:PACShareText(@"这台 Mac 已撤销屏幕录制权限。")]; return; }
        if (self->_wakingDisplay) {
            if (![self canWakeDisplay]) { [self end:cause.localizedDescription]; return; }
            if (!displayAwake()) { [self restartCapture:cause]; return; }
        }
        [SCShareableContent getShareableContentExcludingDesktopWindows:NO onScreenWindowsOnly:YES
            completionHandler:^(SCShareableContent *content, NSError *error) {
                dispatch_async(dispatch_get_main_queue(), ^{
                    if (self.stopped) return;
                    if (self->_wakingDisplay && ![self canWakeDisplay]) { [self end:cause.localizedDescription]; return; }
                    if (error && ([self captureInterrupted:error] || (self->_wakingDisplay && missingCaptureSource(error)))) {
                        [self restartCapture:error];
                        return;
                    }
                    if (error) { [self end:error.localizedDescription]; return; }
                    [self startStream:content];
                    if (!self.stopped) [self refreshSharing];
                });
            }];
    });
}

// The display is waking or the layout is changing. Keep the same capture target.
- (void)recaptureDisplay {
    SCStream *old = _stream;
    @synchronized (self) {
        _stream = nil;
        _reconfiguring = NO;
    }
    [old stopCaptureWithCompletionHandler:nil];
    [self restartCapture:[NSError errorWithDomain:SCStreamErrorDomain
        code:SCStreamErrorFailedApplicationConnectionInterrupted
        userInfo:@{NSLocalizedDescriptionKey: PACShareText(@"所选的显示器不可用。")}]];
}

// Settings changed mid-session: no new consent. Record what is wanted; reconcile brings the
// capture there one change at a time.
- (void)applyConfig:(pac_share_config)c {
    if (_stopped) return;
    pac_share_config old;
    @synchronized (self) { old = _config; }
    // Giving up control also takes down the cover the controller opened.
    if (_privacyRemote && !c.control) [self dropCover];
    if (_privacyPanel && (!c.control || old.display != c.display)) {
        [self privacyContextChanged:nil];
        return;
    }
    id<PACShareEncoder> encoder = nil;
    if (old.codec != c.codec) {
        encoder = PACShareEncoderFor(c.codec);
        if (!encoder) { [self end:PACShareText(@"这台 Mac 不支持所选的画面编码。")]; return; }
    }
    @synchronized (self) {
        if (!_audioAllowed) c.audio_id = 0;
        if (!_microphone || !_control || !c.control) c.microphone_id = 0;
        if (encoder) _encoder = encoder;
        _config = c;
    }
    if (old.audio_id != c.audio_id) [self refreshSharing];
    if (_microphone && (!c.control || (old.microphone_id && old.microphone_id != c.microphone_id && ![_microphone mute]))) {
        [self revokeMicrophone:nil];
    }
    if (old.microphone_id != c.microphone_id) [self refreshSharing];
    if (_accepted && old.control != c.control) {
        if (!c.control) _control = NO; // Control can only be given up mid-session, never gained.
        [self refreshSharing];
    }
    if (old.privacy != c.privacy) [self setRemoteCover:c.privacy != 0];
    if (!_stream) return; // startStream reads the latest config.
    [self reconcile];
    // A new quality or a keyframe request on a static screen: encode the last buffer again.
    if (old.seq != c.seq || old.keyframe != c.keyframe) [self reemitLatest];
}

- (void)reconcile {
    if (_stopped || !_stream) return;
    pac_share_config want, have;
    BOOL busy;
    @synchronized (self) {
        want = _config;
        have = _captured;
        busy = _reconfiguring;
    }
    switch (pac_share_plan(want, have, busy)) {
    case PAC_SHARE_PLAN_UPDATE: {
        CGSize size = CGSizeMake(want.width, want.height);
        @synchronized (self) {
            _reconfiguring = YES;
        }
        SCStream *stream = _stream;
        [stream updateConfiguration:[self streamConfiguration:size config:want] completionHandler:^(NSError *error) {
            [self captureApplied:want size:size stream:stream error:error];
        }];
        return;
    }
    case PAC_SHARE_PLAN_SWITCH:
        if (!CGPreflightScreenCaptureAccess()) {
            [self end:PACShareText(@"这台 Mac 已撤销屏幕录制权限。")];
            return;
        }
        @synchronized (self) { _reconfiguring = YES; }
        [SCShareableContent getShareableContentExcludingDesktopWindows:NO onScreenWindowsOnly:YES
            completionHandler:^(SCShareableContent *content, NSError *error) {
                dispatch_async(dispatch_get_main_queue(), ^{ [self switchDisplay:content error:error]; });
            }];
        return;
    }
}

// Switch to the display wanted now, which may differ from the one that started this switch.
- (void)switchDisplay:(SCShareableContent *)content error:(NSError *)error {
    if (_stopped || !_stream) return; // a restart reads the latest config
    if (_privacyPanel) { [self privacyContextChanged:nil]; return; }
    if (error && [self captureInterrupted:error]) { [self stream:_stream failed:error]; return; }
    if (error) { [self end:error.localizedDescription]; return; }
    pac_share_config target, have;
    @synchronized (self) {
        target = _config;
        have = _captured;
    }
    if (target.window || have.window) {
        // A window share keeps its window: the session never retargets it.
        [self end:PACShareText(@"共享的窗口不能更换。")];
        return;
    }
    if (target.display == have.display) {
        // Switched back meanwhile: nothing to change on the filter; plan again.
        @synchronized (self) { _reconfiguring = NO; }
        [self reconcile];
        [self reemitLatest];
        return;
    }
    SCDisplay *display = [self selectedDisplay:content config:target];
    if (!display && pac_layout_expected()) { [self recaptureDisplay]; return; }
    if (!display) { [self end:PACShareText(@"所选的显示器不可用。")]; return; }
    SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display excludingWindows:@[]];
    CGSize size = [self frameSize:display config:target];
    SCStream *stream = _stream;
    [stream updateContentFilter:filter completionHandler:^(NSError *filterError) {
        if (filterError) { [self captureApplied:target size:size stream:stream error:filterError]; return; }
        // Samples shown before the filter switched may still show the old display.
        @synchronized (self) {
            if (stream != self->_stream) return;
            self->_capturedSince = mach_absolute_time();
        }
        [stream updateConfiguration:[self streamConfiguration:size config:target] completionHandler:^(NSError *configError) {
            [self captureApplied:target size:size stream:stream error:configError];
        }];
    }];
}

// ScreenCaptureKit now follows target. Called on any queue.
- (void)captureApplied:(pac_share_config)target size:(CGSize)size stream:(SCStream *)stream error:(NSError *)error {
    @synchronized (self) { if (stream != _stream) return; }
    if (error && [self captureInterrupted:error]) {
        dispatch_async(dispatch_get_main_queue(), ^{ [self stream:stream failed:error]; });
        return;
    }
    if (error) {
        int recovery;
        @synchronized (self) { recovery = pac_share_failed_update(target, _captured); }
        if (recovery == PAC_SHARE_WAIT_FOR_FALLBACK) {
            // No stream for this sequence: the session restores normal settings on its next checks.
            dispatch_async(dispatch_get_main_queue(), ^{
                if (self.stopped) return;
                @synchronized (self) { self->_reconfiguring = NO; }
                if (!pac_share_same_capture(self.config, target)) [self reconcile];
            });
            return;
        }
        if (recovery == PAC_SHARE_RETRY_SILENT) {
            // Retain the screen when the optional audio capture cannot start.
            dispatch_async(dispatch_get_main_queue(), ^{
                if (self.stopped) return;
                @synchronized (self) { self->_reconfiguring = NO; }
                [self revokeAudio:nil];
                [self reconcile];
            });
            return;
        }
        dispatch_async(dispatch_get_main_queue(), ^{ [self end:error.localizedDescription]; });
        return;
    }
    BOOL displayChanged;
    @synchronized (self) {
        if (stream != _stream) return;
        displayChanged = _captured.display != target.display;
        if (_audioQueue && _captured.audio_id != target.audio_id) {
            // Delayed callbacks queued before this start must not enter a new playback epoch.
            dispatch_async(_audioQueue, ^{ self.audioOutputID = target.audio_id; });
        }
        _captured = target;
        _capturedSize = size;
        _reconfiguring = NO;
    }
    dispatch_async(dispatch_get_main_queue(), ^{
        if (self.stopped) return;
        if (displayChanged && self.accepted) [self refreshSharing];
        [self reconcile];
    });
    // The first sample of the new capture may have arrived while the change was in flight.
    [self reemitLatest];
}

- (void)reemitLatest {
    dispatch_queue_t queue = _frameQueue;
    if (!queue) return;
    dispatch_async(queue, ^{
        CVPixelBufferRef buffer = NULL;
        uint64_t shown = 0;
        @synchronized (self) {
            if (self->_latestBuffer) buffer = CVPixelBufferRetain(self->_latestBuffer);
            shown = self->_latestShown;
        }
        if (!buffer) return;
        [self emitBuffer:buffer shown:shown refining:NO];
        CVPixelBufferRelease(buffer);
    });
}

// New content could not be sent yet. Runs on the frame queue with self locked.
- (void)skippedPicture {
    if ([_encoder respondsToSelector:@selector(skipped)]) [_encoder skipped];
}

// Encode a buffer that belongs to the current capture and hand it on. Runs on the frame queue.
- (void)emitBuffer:(CVPixelBufferRef)buffer shown:(uint64_t)shown refining:(BOOL)refining {
    int width = (int)CVPixelBufferGetWidth(buffer), height = (int)CVPixelBufferGetHeight(buffer);
    pac_share_config c;
    uint64_t seq, generation;
    BOOL force;
    id<PACShareEncoder> encoder;
    @synchronized (self) {
        if (_stopped) return;
        if (!pac_share_frame_current(_reconfiguring, shown, _capturedSince, width, height,
                (int)_capturedSize.width, (int)_capturedSize.height)) return;
        c = _config;
        seq = pac_share_frame_seq(_config, _captured);
        // Never encode a YUV capture as a color-verified BGRA frame, or
        // publish a newly selected codec under the old capture sequence. The same goes for 4:4:4:
        // a sample captured in 4:2:0 has already lost the color detail.
        if (c.codec != _captured.codec || (seq != c.seq && (c.quality == 1.0 || _captured.quality == 1.0))) return;
        if (PACSharePixelFormat(c) != PACSharePixelFormat(_captured) ||
            CVPixelBufferGetPixelFormatType(buffer) != PACSharePixelFormat(c)) return;
        force = c.keyframe != _keyframeSeen;
        // Until AppKit delivers the first keyframe, a delta could overwrite it in _pendingFrame.
        if (c.codec == 1 && (_openingH264 || (!force && pac_share_busy(_handle, 0)))) {
            _retryLatest = !_latestEncoded;
            [self skippedPicture];
            return;
        }
        _openingH264 = !_ready && c.codec == 1;
        _retryLatest = NO;
        generation = _sampleGeneration;
        _keyframeSeen = c.keyframe;
        encoder = _encoder;
    }
    NSTimeInterval started = NSProcessInfo.processInfo.systemUptime;
    int64_t captured = (int64_t)(NSDate.date.timeIntervalSince1970 * 1000);
    // JPEG completes here; H.264 completes on VideoToolbox's thread once the hardware is done,
    // while the next sample can already go in.
    [encoder encode:buffer config:c forceKeyframe:force completion:^(NSData *data, BOOL key) {
        if ((c.codec == 0 && c.quality == 1.0 &&
             (!data.length || (c.max_bytes > 0 && data.length > (NSUInteger)c.max_bytes))) ||
            (c.codec == 1 && c.hevc == PAC_SHARE_HEVC_HDR && key && !data.length)) {
            @synchronized (self) {
                if (self->_ready && !self->_stopped && self->_config.seq == seq) {
                    if (c.codec == 1) self->_openingH264 = NO;
                    pac_share_frame(self->_handle, NULL, 0, c.codec, width, height, 1, captured, 0, seq);
                }
            }
            return;
        }
        if (!data) {
            @synchronized (self) {
                if (c.codec == 1) self->_openingH264 = NO;
                if (force) {
                    if (self->_keyframeSeen == c.keyframe) self->_keyframeSeen = c.keyframe - 1;
                } else if (c.codec == 1 && self->_sampleGeneration == generation && !self->_latestEncoded) {
                    self->_retryLatest = YES;
                }
                // New content the encoder had no room for. The session lowers the quality only on
                // these, since frames overlapping in the hardware may each take longer than an interval.
                if (c.codec == 1 && !force && !refining && self->_ready && !self->_stopped) pac_share_skipped(self->_handle);
            }
            if (force) [self retryKeyframe];
            return;
        }
        if (refining) {
            @synchronized (self) { if (self->_sampleGeneration == generation) self->_refinements++; }
        }
        PACShareEncodedFrame *frame = [PACShareEncodedFrame new];
        frame.data = data;
        frame.width = width;
        frame.height = height;
        frame.key = key ? 1 : 0;
        frame.codec = c.codec;
        frame.captureMs = captured;
        frame.encodeUs = (int64_t)((NSProcessInfo.processInfo.systemUptime - started) * 1e6);
        frame.seq = seq;
        [self deliverEncoded:frame config:c generation:generation];
    }];
}

// A wanted keyframe was not produced (encoder reset, hardware busy). On a still screen no new
// sample would ask again, so encode the latest picture again shortly, a bounded number of times.
static const int PACShareKeyframeRetries = 10;

- (void)retryKeyframe {
    @synchronized (self) {
        if (_stopped || _keyframeRetries >= PACShareKeyframeRetries) return;
        _keyframeRetries++;
    }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 50 * NSEC_PER_MSEC), _frameQueue, ^{ [self reemitLatest]; });
}

// Hands an encoded frame on: to Go once the session is ready, otherwise kept as the first frame.
- (void)deliverEncoded:(PACShareEncodedFrame *)frame config:(pac_share_config)c generation:(uint64_t)generation {
    NSData *data = frame.data;
    @synchronized (self) {
        if (frame.key) _keyframeRetries = 0;
        if (_stopped || !data.length || (c.max_bytes > 0 && data.length > (NSUInteger)c.max_bytes)) {
            if (c.codec == 1) _openingH264 = NO;
            return;
        }
        if (_sampleGeneration == generation) {
            if (!_latestEncoded) _refineAttempts = 0;
            _latestEncoded = YES;
            _retryLatest = NO;
        }
        if (_ready) PACDeliverFrame(_handle, frame);
        else {
            if (!_pendingFrame) dispatch_async(dispatch_get_main_queue(), ^{ [self deliverFirstFrame]; });
            _pendingFrame = frame;
        }
    }
}

// Paint-over for H.264: once no new sample arrived for a moment, encode the last picture again
// (up to three times). Each pass is a cheap delta frame that spends the bitrate on detail.
// A pass the encoder dropped is tried again, within a bound for a session that drops them all.
static const int64_t PACShareRefineDelayNs = 150 * NSEC_PER_MSEC;
static const int PACShareRefinePasses = 3;
static const int PACShareRefineAttempts = 6;

// Call with self locked. A picture that never went out is never done: a still screen sends no other.
- (BOOL)refined {
    return _latestEncoded && (_refinements >= PACShareRefinePasses || _refineAttempts >= PACShareRefineAttempts);
}

- (void)scheduleRefine {
    uint64_t generation;
    int64_t delay;
    BOOL retry;
    @synchronized (self) {
        if (_stopped || _config.codec != 1 || [self refined]) return;
        generation = _sampleGeneration;
        // ScreenCaptureKit may never send another sample after a click. Retry missed content
        // at capture cadence, without speeding up the extra detail passes. Slow down when the
        // encoder keeps refusing it.
        retry = _retryLatest;
        delay = retry && _refineAttempts < PACShareRefineAttempts ? MIN(PACShareRefineDelayNs, NSEC_PER_SEC / MAX(1, _config.fps)) : PACShareRefineDelayNs;
    }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, delay), _frameQueue, ^{
        CVPixelBufferRef buffer = NULL;
        uint64_t shown = 0;
        @synchronized (self) {
            if (self->_stopped || self->_config.codec != 1 ||
                self->_sampleGeneration != generation || !self->_latestBuffer || [self refined]) return;
            // A keyframe request may already have resubmitted the skipped sample.
            if ((!retry || self->_retryLatest) && !self->_openingH264) {
                if (!pac_share_busy(self->_handle, self->_latestEncoded)) {
                    self->_refineAttempts++;
                    buffer = CVPixelBufferRetain(self->_latestBuffer);
                    shown = self->_latestShown;
                } else if (!self->_latestEncoded) [self skippedPicture];
            }
        }
        if (buffer) {
            [self emitBuffer:buffer shown:shown refining:YES];
            CVPixelBufferRelease(buffer);
        }
        [self scheduleRefine];
    });
}

// Keep the first complete frame even when a static desktop produces no further samples.
- (void)deliverFirstFrame {
    if (_stopped) return;
    if (_privacyPanel && (![self privacyIntact] || ![self privacyVisible])) { [self privacyContextChanged:nil]; return; }
    if (!desktopAvailable() || pac_share_cancelled(_handle)) {
        [self end:PACShareText(@"屏幕共享已停止。")];
        return;
    }
    if (_bound && pac_share_revoked(_handle)) {
        [self end:PACShareText(@"这台 Mac 已撤销此控制端的授权。")];
        return;
    }
    @synchronized (self) {
        if (_stopped || _ready || !_pendingFrame) return;
        if (_rememberOnReady && !pac_share_remember(_handle, _control)) {
            [self end:PACShareText(@"无法记住授权。请重新连接并取消勾选记住权限。")];
            return;
        }
        if (_audioAllowed) pac_share_audio_permission(_handle, 1);
        if (_microphone && _control && _config.control) {
            if (desktopLocked()) [self revokeMicrophone:nil];
            else pac_share_microphone_permission(_handle, 1);
        }
        if (_remotePrivacy && _control && _config.control && !_config.window) pac_share_privacy_permission(_handle, 1);
        pac_share_ready(_handle, _control);
        _ready = YES;
        _openingH264 = NO;
        PACDeliverFrame(_handle, _pendingFrame);
        _pendingFrame = nil;
    }
}

- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
    dispatch_async(dispatch_get_main_queue(), ^{ [self stream:stream failed:error]; });
}

- (void)streamDidBecomeInactive:(SCStream *)stream {
    dispatch_async(dispatch_get_main_queue(), ^{ [self privacyContextChanged:nil]; });
}

- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)sample ofType:(SCStreamOutputType)type {
    @autoreleasepool {
        @synchronized (self) { if (stream != _stream) return; }
        if (@available(macOS 13.0, *)) {
            if (type == SCStreamOutputTypeAudio) {
                int16_t pcm[PACAudioMaxSamples];
                size_t length = PACSharePCM16(sample, pcm);
                @synchronized (self) {
                    if (length && !_stopped && _ready && _audioAllowed && _config.audio_id &&
                        _audioOutputID == _config.audio_id &&
                        _captured.audio_id == _config.audio_id) {
                        pac_share_audio(_handle, _config.audio_id, pcm, (int)length);
                    }
                }
                return;
            }
        }
        if (type != SCStreamOutputTypeScreen || !CMSampleBufferIsValid(sample)) return;
        NSArray *attachments = (__bridge NSArray *)CMSampleBufferGetSampleAttachmentsArray(sample, NO);
        NSNumber *status = attachments.firstObject[SCStreamFrameInfoStatus];
        if (!status) return;
        if (status.integerValue == SCFrameStatusBlank || status.integerValue == SCFrameStatusStopped) {
            dispatch_async(dispatch_get_main_queue(), ^{ [self captureEnded:stream recheck:YES]; });
            return;
        }
        // A suspended update can resume on this stream, e.g. across a Space transition.
        if (status.integerValue == SCFrameStatusSuspended) {
            dispatch_async(dispatch_get_main_queue(), ^{ [self privacyContextChanged:nil]; });
            return;
        }
        if (status.integerValue != SCFrameStatusComplete && status.integerValue != SCFrameStatusStarted) return;
        CVImageBufferRef buffer = CMSampleBufferGetImageBuffer(sample);
        if (!buffer) return;
        NSNumber *displayTime = attachments.firstObject[SCStreamFrameInfoDisplayTime];
        // Never substitute callback execution time: a delayed old-display sample missing
        // SCStreamFrameInfoDisplayTime must be dropped after a display switch (since > 0).
        uint64_t shown = displayTime ? displayTime.unsignedLongLongValue : 0;
        @synchronized (self) {
            if (_stopped || stream != _stream) return;
            _restarts = 0;
            if (_capturedSince > 0 && (shown == 0 || shown < _capturedSince)) return;
            // The first sample of the wanted format can beat captureApplied.
            // A late old sample must never evict the only picture available
            // for keyframe and backpressure retries, even during the change.
            if (CVPixelBufferGetPixelFormatType(buffer) != PACSharePixelFormat(_config)) return;
            if (!_reconfiguring && (CVPixelBufferGetWidth(buffer) != (size_t)_capturedSize.width ||
                                    CVPixelBufferGetHeight(buffer) != (size_t)_capturedSize.height)) return;
            CVPixelBufferRetain(buffer);
            if (_latestBuffer) CVPixelBufferRelease(_latestBuffer);
            _latestBuffer = buffer;
            _latestShown = shown;
            _sampleGeneration++;
            _latestEncoded = NO;
            _retryLatest = NO;
            _refinements = _refineAttempts = 0;
        }
        [self emitBuffer:buffer shown:shown refining:NO];
        [self scheduleRefine];
    }
}

- (void)start {
    if (pac_share_cancelled(_handle)) { [self end:nil]; return; }
    _deadline = NSProcessInfo.processInfo.systemUptime + 60;
    [NSDistributedNotificationCenter.defaultCenter addObserver:self selector:@selector(screenLocked:)
        name:@"com.apple.screenIsLocked" object:nil];
    if (_bound) [NSDistributedNotificationCenter.defaultCenter addObserver:self selector:@selector(grantChanged:)
        name:@"com.personalagentcomputer.pac-node.screen-grant-revoked" object:nil];
    NSNotificationCenter *workspace = NSWorkspace.sharedWorkspace.notificationCenter;
    for (NSString *name in @[NSWorkspaceSessionDidResignActiveNotification, NSWorkspaceWillPowerOffNotification,
            NSWorkspaceWillSleepNotification]) {
        [workspace addObserver:self selector:@selector(desktopChanged:) name:name object:nil];
    }
    [workspace addObserver:self selector:@selector(screensSlept:) name:NSWorkspaceScreensDidSleepNotification object:nil];
    _originalLayout = displayLayout();
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(screenParametersChanged:)
        name:NSApplicationDidChangeScreenParametersNotification object:nil];
    _timer = [NSTimer scheduledTimerWithTimeInterval:0.2 repeats:YES block:^(NSTimer *timer) {
        if (pac_share_cancelled(self.handle)) [self end:nil];
        else if (!desktopAvailable()) [self end:PACShareText(@"这台 Mac 的桌面不可用（已注销或切换到其他用户）。")];
        else if (self.privacyPanel && ![self privacyIntact]) [self privacyContextChanged:nil];
        else if ((!self.accepted || self.audioAllowed || self.microphone) && desktopLocked()) [self screenLocked:nil];
        else if (self.bound && NSProcessInfo.processInfo.systemUptime >= self.checkGrantAt) {
            self.checkGrantAt = NSProcessInfo.processInfo.systemUptime + 0.5;
            if (pac_share_revoked(self.handle)) { [self end:PACShareText(@"这台 Mac 已撤销此控制端的授权。")]; return; }
        }
        if (self.stopped) return;
        if (!self.ready && NSProcessInfo.processInfo.systemUptime > self.deadline) [self end:PACShareText(@"这台 Mac 的共享请求已超时。")];
        else if (self.ready && (!CGPreflightScreenCaptureAccess() ||
                (self.control && !CGPreflightPostEventAccess() && !AXIsProcessTrusted()))) {
            [self end:PACShareText(@"这台 Mac 已撤销屏幕或辅助功能权限。")];
        }
    }];
    if (_trusted && !_askAudio) [self accept:_offersControl];
    else [self presentConsent];
}
@end

// The one session of this process; touched on the main thread only.
API_AVAILABLE(macos(12.3)) static PACScreenShare *currentShare;

void pac_share_configure(pac_share_config config) {
    if (@available(macOS 12.3, *)) {
        dispatch_async(dispatch_get_main_queue(), ^{ [currentShare applyConfig:config]; });
    }
}

void pac_share_microphone_frame(uint64_t id, void *data, int size, int64_t ttl) {
    if (@available(macOS 13.0, *)) {
        if (!id || !data || size != PACMicBytes || ttl <= 0 || ttl > 60 * NSEC_PER_MSEC) return;
        // At most two blocks may be waiting for AppKit. Never retain Go memory.
        static atomic_uint pending;
        if (atomic_fetch_add(&pending, 1) >= 2) {
            atomic_fetch_sub(&pending, 1);
            return;
        }
        @autoreleasepool {
            NSTimeInterval deadline = NSProcessInfo.processInfo.systemUptime + (double)ttl / NSEC_PER_SEC;
            NSData *pcm = [NSData dataWithBytes:data length:size];
            dispatch_async(dispatch_get_main_queue(), ^{
                atomic_fetch_sub(&pending, 1);
                if (NSProcessInfo.processInfo.systemUptime < deadline)
                    [currentShare playMicrophone:pcm epoch:id];
            });
        }
    }
}

void pac_share_microphone_stop(void) {
    if (@available(macOS 13.0, *)) {
        dispatch_async(dispatch_get_main_queue(), ^{ [currentShare revokeMicrophone:nil]; });
    }
}

char *pac_run_share(uintptr_t handle, const char *peer, int control, int bound, int trusted, int audioCapable, int askAudio, int microphoneCapable, int remotePrivacy, pac_share_config config) {
    @autoreleasepool {
        if (@available(macOS 12.3, *)) {
            if (!NSThread.isMainThread) return strdup(PACShareText(@"屏幕共享需要在 macOS 主线程上启动。").UTF8String);
            if (!pac_share_graphic_session()) return strdup(PACShareText(@"屏幕共享需要从已登录用户的图形会话启动。").UTF8String);
            if (!desktopAvailable()) return strdup(PACShareText(@"请先登录这台 Mac 的桌面，再开始屏幕共享。").UTF8String);
            // Nobody can see or click the consent panel on the lock screen: only a remembered
            // controller may connect while the Mac is locked.
            if (!trusted && desktopLocked()) {
                return strdup((control ? PACShareText(@"这台 Mac 已锁定，而此控制端还没有被记住为可查看和控制。请先在这台 Mac 解锁时连接一次，选择「允许查看和控制」并勾选「记住此控制端的屏幕查看与控制权限」，之后锁屏时也能直接连接。")
                                       : PACShareText(@"这台 Mac 已锁定，而此控制端还没有被记住。请先在这台 Mac 解锁时连接一次并勾选「记住此控制端的屏幕查看与控制权限」，之后锁屏时也能直接连接。")).UTF8String);
            }
            if (!wakeDisplays(3)) return strdup(PACShareText(@"无法唤醒这台 Mac 的显示器，请稍后再试。").UTF8String);
            [NSApplication sharedApplication];
            [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
            PACScreenShare *session = [PACScreenShare new];
            session.handle = handle;
            session.peer = [NSString stringWithUTF8String:peer] ?: @"PAC";
            session.offersControl = control != 0;
            session.bound = bound > 0;
            session.storeUnavailable = bound < 0;
            session.trusted = trusted != 0;
            if (@available(macOS 13.0, *)) {
                session.audioCapable = audioCapable != 0;
                session.microphoneCapable = microphoneCapable && control && session.audioCapable;
                session.remotePrivacyOffered = remotePrivacy >= 0;
                session.remotePrivacy = remotePrivacy > 0;
            }
            session.askAudio = askAudio && session.audioCapable && session.offersControl &&
                session.trusted && !desktopLocked();
            session.config = config;
            currentShare = session;
            // Wait for AppKit to finish launching before presenting the consent panel.
            dispatch_async(dispatch_get_main_queue(), ^{ [session start]; });
            [NSApp run];
            [session end:nil];
            [NSDistributedNotificationCenter.defaultCenter removeObserver:session];
            [NSWorkspace.sharedWorkspace.notificationCenter removeObserver:session];
            [NSNotificationCenter.defaultCenter removeObserver:session];
            currentShare = nil;
            return session.failure ? strdup(session.failure.UTF8String) : NULL;
        }
        return strdup(PACShareText(@"屏幕共享需要 macOS 12.3 或更新版本。").UTF8String);
    }
}

int pac_share_h264_available(void) {
    @autoreleasepool {
        return PACShareH264Available() ? 1 : 0;
    }
}

int pac_share_hdr_probe(void *output, int capacity) {
#if defined(__arm64__) && __MAC_OS_X_VERSION_MAX_ALLOWED >= 150000
    if (@available(macOS 15.0, *)) {
        @autoreleasepool {
            NSData *data = PACShareHDRSample();
            if (!data.length || data.length > (NSUInteger)capacity) return 0;
            memcpy(output, data.bytes, data.length);
            return (int)data.length;
        }
    }
#endif
    return 0;
}

int pac_share_hevc444_probe(void *output, int capacity) {
    @autoreleasepool {
        NSData *data = PACShareHEVC444Sample();
        if (!data.length || data.length > (NSUInteger)capacity) return 0;
        memcpy(output, data.bytes, data.length);
        return (int)data.length;
    }
}

int pac_share_hevc_available(void) {
    @autoreleasepool {
        return PACShareHEVCAvailable() ? 1 : 0;
    }
}
