// Isolate the SDK in a short-lived process. It forwards PAC v2 H.264 and
// opaque authenticated input packets. No desktop, camera, audio or system
// input access, no AppKey and no access to the input encryption key.
#import <AppKit/AppKit.h>
#import "ByteRTCEngine.h"
#import "ByteRTCRoom.h"
#include <fcntl.h>
#include <stdatomic.h>
#include <unistd.h>

enum { control = 1, video = 2, videoHeader = 14, maxVideo = 8 << 20, maxControl = 64 << 10 };
static int outputFD;
static dispatch_queue_t outputQ;
static atomic_int pending;
// One helper per screen. Invalidate queued pictures as a group, never
// dropping half of a frame already being written to the pipe.
static atomic_uint videoGeneration;

static BOOL readAll(void *p, size_t n) {
    while (n) {
        ssize_t r = read(STDIN_FILENO, p, n);
        if (r < 0 && errno == EINTR) continue;
        if (r <= 0) return NO;
        n -= r;
        p = (char *)p + r;
    }
    return YES;
}

static void writeAll(const void *p, size_t n) {
    while (n) {
        ssize_t r = write(outputFD, p, n);
        if (r < 0 && errno == EINTR) continue;
        if (r <= 0) _exit(1);
        n -= r;
        p = (const char *)p + r;
    }
}

static NSData *readPacket(uint8_t *type) {
    uint8_t h[5];
    if (!readAll(h, sizeof h)) return nil;
    *type = h[0];
    uint32_t length = OSReadBigInt32(h, 1);
    if (!length || length > (*type == control ? maxControl : *type == video ? maxVideo : 0)) return nil;
    NSMutableData *data = [NSMutableData dataWithLength:length];
    return readAll(data.mutableBytes, length) ? data : nil;
}

static void output(uint8_t type, NSData *body) {
    // Never stall an SDK callback or allow an unresponsive reader to grow the heap.
    if (atomic_fetch_add(&pending, 1) >= 32) _exit(3);
    unsigned generation = atomic_load(&videoGeneration);
    dispatch_async(outputQ, ^{
        if (type == video && generation != atomic_load(&videoGeneration)) {
            atomic_fetch_sub(&pending, 1);
            return;
        }
        uint8_t h[5] = {type};
        OSWriteBigInt32(h, 1, (uint32_t)body.length);
        writeAll(h, sizeof h);
        writeAll(body.bytes, body.length);
        atomic_fetch_sub(&pending, 1);
    });
}

static void notify(NSDictionary *fields) {
    NSData *msg = [NSJSONSerialization dataWithJSONObject:fields options:0 error:nil];
    if (msg) output(control, msg);
}

static BOOL check(NSString *op, NSInteger status) {
    if (!status) return YES;
    notify(@{@"type":@"error", @"op":op, @"code":@(status)});
    return NO;
}

static BOOL validString(id s, NSUInteger max) {
    return [s isKindOfClass:NSString.class] && [s length] > 0 && [s length] <= max;
}

static BOOL hasStartCode(NSData *d) {
    const unsigned char *p = d.bytes;
    return d.length > 4 && p[0] == 0 && p[1] == 0 && (p[2] == 1 || (p[2] == 0 && p[3] == 1));
}

@interface PACRTC : NSObject <ByteRTCEngineDelegate, ByteRTCRoomDelegate,
    ByteRTCExternalVideoEncoderEventHandler, ByteRTCRemoteEncodedVideoFrameObserver>
@property(nonatomic, strong) ByteRTCEngine *engine;
@property(nonatomic, strong) ByteRTCRoom *room;
@property(nonatomic, copy) NSString *peer;
@property(atomic, copy) NSString *stream;
@property(nonatomic) BOOL publish;
@property(nonatomic) BOOL inputOnly;
@property(atomic) BOOL started;
@property(atomic) BOOL paused;
@property(atomic) BOOL needsKeyframe;
@property(nonatomic) NSInteger width, height;
@property(nonatomic, strong) ByteRTCVideoEncoderConfig *encoder;
@property(nonatomic) uint64_t lastSendMs;
@property(nonatomic) uint64_t lastPlaybackMs;
@property(nonatomic) BOOL waitingForRecovery;
@property(nonatomic, copy) NSString *logDir;
@end

@implementation PACRTC
- (BOOL)open:(NSDictionary *)config {
    NSString *app = config[@"appId"], *room = config[@"room"], *token = config[@"token"];
    NSString *uid = config[@"uid"], *peer = config[@"peer"], *role = config[@"role"];
    if (!validString(app, 24) || app.length != 24 || !validString(room, 128) ||
        !validString(uid, 128) || !validString(peer, 128) || [peer isEqual:uid] ||
        !validString(token, 4096) || !([role isEqual:@"publish"] || [role isEqual:@"subscribe"])) return NO;
    _peer = peer;
    _publish = [role isEqual:@"publish"];
    _inputOnly = [config[@"inputOnly"] boolValue];
    _width = [config[@"width"] integerValue];
    _height = [config[@"height"] integerValue];
    NSInteger fps = [config[@"fps"] integerValue], kbps = [config[@"kbps"] integerValue];
    if (_width <= 0 || _width > 4096 || _height <= 0 || _height > 4096 ||
        fps < 1 || fps > 60 || kbps < 250 || kbps > 24000) return NO;
    ByteRTCLogConfig *logs = [ByteRTCLogConfig new];
    logs.logLevel = ByteRTCLocalLogLevelNone;
    self.logDir = [NSTemporaryDirectory() stringByAppendingPathComponent:NSUUID.UUID.UUIDString];
    if (![NSFileManager.defaultManager createDirectoryAtPath:self.logDir withIntermediateDirectories:NO
        attributes:@{NSFilePosixPermissions:@0700} error:nil]) return NO;
    logs.logPath = self.logDir;
    logs.logFileSize = 1;
    logs.logFilenamePrefix = @"pac_rtc";
    if (!check(@"logs", [ByteRTCEngine setLogConfig:logs])) return NO;
    ByteRTCEngineConfig *ec = [ByteRTCEngineConfig new];
    ec.appID = app;
    _engine = [ByteRTCEngine createRTCEngine:ec delegate:self];
    if (!_engine) return check(@"engine", -1);
    if (_publish && !_inputOnly) {
        ByteRTCVideoEncoderConfig *v = [ByteRTCVideoEncoderConfig new];
        v.width = _width;
        v.height = _height;
        v.frameRate = fps;
        v.maxBitrate = kbps;
        _encoder = v;
        if (!check(@"source", [_engine setVideoSourceType:ByteRTCVideoSourceTypeEncodedManualSimulcast]) ||
            !check(@"handler", [_engine setExternalVideoEncoderEventHandler:self]) ||
            !check(@"layers", [_engine setLocalSimulcastMode:ByteRTCVideoSimulcastModeOnlyOne]) ||
            !check(@"encoder", [_engine setVideoEncoderConfig:v])) return NO;
    } else if (!_inputOnly && !check(@"observer", [_engine registerRemoteEncodedVideoFrameObserver:self])) return NO;
    _room = [_engine createRTCRoom:room];
    if (!_room || !check(@"delegate", [_room setRTCRoomDelegate:self])) return NO;
    ByteRTCUserInfo *user = [ByteRTCUserInfo new];
    user.userId = uid;
    user.extraInfo = @"";
    ByteRTCRoomConfig *rc = [ByteRTCRoomConfig new];
    NSString *profile = config[@"profile"];
    if ([profile isEqual:@"low"]) rc.profile = ByteRTCRoomProfileLowLatency;
    else if ([profile isEqual:@"game-streaming"]) rc.profile = ByteRTCRoomProfileGameStreaming;
    else if ([profile isEqual:@"default"]) rc.profile = ByteRTCRoomProfileCommunication;
    else return NO;
    rc.isPublishAudio = NO;
    rc.isPublishVideo = NO;
    rc.isAutoSubscribeAudio = NO;
    rc.isAutoSubscribeVideo = NO;
    return check(@"join", [_room joinRoom:token userInfo:user userVisibility:YES roomConfig:rc]);
}

- (void)close {
    self.started = NO;
    [_room setRTCRoomDelegate:nil];
    if (_publish && !_inputOnly) {
        [_room publishStreamVideo:NO];
        [_engine setExternalVideoEncoderEventHandler:nil];
    } else if (!_inputOnly) {
        [_engine registerRemoteEncodedVideoFrameObserver:nil];
    }
    [_room leaveRoom];
    [_room destroy];
    [ByteRTCEngine destroyRTCEngine];
    _room = nil;
    _engine = nil;
    if (self.logDir) [NSFileManager.defaultManager removeItemAtPath:self.logDir error:nil];
}

- (void)rtcEngine:(ByteRTCEngine *)engine onError:(ByteRTCErrorCode)code {
    check(@"engine", code);
}

- (void)rtcEngine:(ByteRTCEngine *)engine onWarning:(ByteRTCWarningCode)code {
    notify(@{@"type":@"warning", @"code":@(code)});
}

- (void)rtcRoom:(ByteRTCRoom *)room onRoomStateChanged:(NSString *)rid withUid:(NSString *)uid
          state:(NSInteger)state extraInfo:(NSString *)extra {
    if (!check(@"room", state)) return;
    notify(@{@"type":@"joined"});
    if (_inputOnly) {
        if (!_publish) notify(@{@"type":@"input_joined", @"inputV1":@YES});
        return;
    }
    if (_publish) dispatch_async(dispatch_get_main_queue(), ^{
        if (self.room) check(@"publish", [self.room publishStreamVideo:YES]);
    });
}

- (void)rtcRoom:(ByteRTCRoom *)room onUserPublishStreamVideo:(NSString *)sid
           info:(ByteRTCStreamInfo *)info isPublish:(BOOL)published {
    if (_inputOnly || _publish || ![info.userId isEqual:_peer]) return;
    if (!published) {
        self.stream = nil;
        notify(@{@"type":@"unpublished"});
        return;
    }
    self.stream = sid;
    dispatch_async(dispatch_get_main_queue(), ^{
        if (!self.room || ![self.stream isEqual:sid]) return;
        if (!check(@"decoder", [self.engine setVideoDecoderConfig:sid withVideoDecoderConfig:ByteRTCVideoDecoderConfigEncode])) return;
        if (check(@"subscribe", [self.room subscribeStreamVideo:sid subscribe:YES])) {
            notify(@{@"type":@"subscribed", @"inputV1":@YES});
        }
    });
}

- (void)onStart:(NSString *)sid info:(ByteRTCStreamInfo *)info {
    self.started = YES;
    notify(@{@"type":@"start"});
}

- (void)onStop:(NSString *)sid info:(ByteRTCStreamInfo *)info {
    self.started = NO;
    notify(@{@"type":@"stop"});
}

- (void)onActiveVideoLayer:(NSString *)sid info:(ByteRTCStreamInfo *)info
            withVideoIndex:(NSInteger)index withActive:(BOOL)active {
    if (index != 0) return;
    BOOL resume = active && self.paused;
    if (!active) self.needsKeyframe = YES;
    self.paused = !active;
    notify(@{@"type":@"active", @"enabled":@(active)});
    if (resume) notify(@{@"type":@"keyframe"});
}

- (void)onRateUpdate:(NSString *)sid info:(ByteRTCStreamInfo *)info withVideoIndex:(NSInteger)index
             withFps:(NSInteger)fps withBitRate:(NSInteger)kbps {
    if (index == 0) notify(@{@"type":@"rate", @"fps":@(fps), @"kbps":@(kbps)});
}

- (void)onRequestKeyFrame:(NSString *)sid info:(ByteRTCStreamInfo *)info withVideoIndex:(NSInteger)index {
    if (index == 0) notify(@{@"type":@"keyframe"});
}

- (void)rtcRoom:(ByteRTCRoom *)room onLocalStreamStats:(NSString *)sid
           info:(ByteRTCStreamInfo *)info stats:(ByteRTCLocalStreamStats *)stats {
    ByteRTCLocalVideoStats *v = stats.videoStats;
    if (_publish && v) notify(@{@"type":@"sent", @"fps":@(v.sentFrameRate), @"kbps":@(v.sentKBitrate),
        @"width":@(v.encodedFrameWidth), @"height":@(v.encodedFrameHeight), @"rtt":@(v.rtt), @"loss":@(v.videoLossRate)});
}

- (void)rtcRoom:(ByteRTCRoom *)room onRemoteStreamStats:(NSString *)sid
           info:(ByteRTCStreamInfo *)info stats:(ByteRTCRemoteStreamStats *)stats {
    ByteRTCRemoteVideoStats *v = stats.videoStats;
    if (!_publish && v && [info.userId isEqual:_peer]) notify(@{@"type":@"received", @"fps":@(v.receivedFrameRate),
        @"kbps":@(v.receivedKBitrate), @"width":@(v.width), @"height":@(v.height),
        @"rtt":@(v.rtt), @"loss":@(v.videoLossRate), @"jitter":@(v.jitter)});
}

- (BOOL)send:(NSData *)body {
    if (_inputOnly || !_publish || body.length <= videoHeader || !self.started) return NO;
    const uint8_t *h = body.bytes;
    NSInteger width = OSReadBigInt16(h, 2), height = OSReadBigInt16(h, 4);
    if (h[0] != 1 || h[1] > 1 || width < 2 || height < 2 || width > 4096 || height > 4096 ||
        (width & 1) || (height & 1)) return NO;
    if (self.paused || (self.needsKeyframe && !h[1])) return YES;
    if (h[1]) self.needsKeyframe = NO;
    if (width != _width || height != _height) {
        // A viewport change always starts a fresh PAC H.264 sequence.
        if (!h[1]) return NO;
        _encoder.width = _width = width;
        _encoder.height = _height = height;
        if (!check(@"resize", [_engine setVideoEncoderConfig:_encoder])) return NO;
    }
    ByteRTCEncodedVideoFrame *frame = [ByteRTCEncodedVideoFrame new];
    frame.data = [body subdataWithRange:NSMakeRange(videoHeader, body.length - videoHeader)];
    if (!hasStartCode(frame.data)) return NO;
    frame.codecType = ByteRTCVideoCodecTypeH264;
    frame.pictureType = h[1] ? ByteRTCVideoPictureTypeI : ByteRTCVideoPictureTypeP;
    frame.width = (int)_width;
    frame.height = (int)_height;
    uint64_t ms = OSReadBigInt64(h, 6);
    if (!ms || ms > INT64_MAX / 1000) return NO;
    _lastSendMs = MAX(ms, _lastSendMs + 1);
    frame.timestampUs = _lastSendMs * 1000;
    frame.timestampDtsUs = frame.timestampUs;
    return check(@"push", [_engine pushExternalEncodedVideoFrame:0 withEncodedVideoFrame:frame]);
}

- (void)onRemoteEncodedVideoFrame:(NSString *)sid info:(ByteRTCStreamInfo *)info
            withEncodedVideoFrame:(ByteRTCEncodedVideoFrame *)frame {
    if (_inputOnly || _publish || ![info.userId isEqual:_peer] || ![sid isEqual:self.stream]) return;
    if (frame.codecType != ByteRTCVideoCodecTypeH264 || frame.width < 2 || frame.width > 4096 ||
        frame.height < 2 || frame.height > 4096 || frame.data.length > maxVideo - videoHeader ||
        !hasStartCode(frame.data)) {
        check(@"format", frame.codecType + 100);
        return;
    }
    NSMutableData *body = [NSMutableData dataWithLength:videoHeader];
    uint8_t *h = body.mutableBytes;
    h[0] = 1;
    h[1] = frame.pictureType == ByteRTCVideoPictureTypeI;
    OSWriteBigInt16(h, 2, frame.width);
    OSWriteBigInt16(h, 4, frame.height);
    [body appendData:frame.data];
    // External decode can return zero timestamps at startup and a different
    // clock later. WebCodecs needs a distinct key per outstanding picture.
    // This receiver-local presentation time is not a capture latency metric.
    @synchronized (self) {
        // Leave room for control traffic when Electron stops draining video.
        // Delta frames are unusable until a new IDR. The gap notification
        // follows any in-flight frame and requests one refresh through PAC.
        if (atomic_load(&pending) >= 12) {
            if (!_waitingForRecovery) {
                _waitingForRecovery = YES;
                atomic_fetch_add(&videoGeneration, 1);
                notify(@{@"type":@"video_gap"});
            }
            return;
        }
        if (_waitingForRecovery && !h[1]) return;
        _waitingForRecovery = NO;
        uint64_t now = (uint64_t)(NSDate.date.timeIntervalSince1970 * 1000);
        _lastPlaybackMs = MAX(now, _lastPlaybackMs + 1);
        OSWriteBigInt64(body.mutableBytes, 6, _lastPlaybackMs);
        output(video, body);
    }
}

// Use only the callback with a message ID. Implementing its legacy variant
// as well causes duplicate notifications with the 3.60 SDK.
- (void)rtcRoom:(ByteRTCRoom *)room onUserBinaryMessageReceived:(NSInteger)msgid
            uid:(NSString *)uid message:(NSData *)packet {
    if (!_publish || room != self.room || ![_peer isEqual:uid] ||
        packet.length <= 28 || packet.length > 512 || atomic_load(&pending) >= 16) return;
    notify(@{@"type":@"sealed_input", @"packet":[packet base64EncodedStringWithOptions:0]});
}

- (void)forwardInput:(id)encoded {
    if (_publish || !validString(encoded, 684)) return;
    NSData *data = [[NSData alloc] initWithBase64EncodedString:encoded options:0];
    if (data.length <= 28 || data.length > 512) return;
    // Negative send results and missing delivery are harmless. PAC always
    // carries the original event and the video session must stay alive.
    [self.room sendUserBinaryMessage:_peer message:data config:ByteRTCMessageConfigReliableOrdered];
}

- (void)run {
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
        for (;;) @autoreleasepool {
            uint8_t type;
            NSData *packet = readPacket(&type);
            if (!packet) break;
            if (type == video) {
                if (![self send:packet]) break;
            } else {
                NSDictionary *cmd = [NSJSONSerialization JSONObjectWithData:packet options:0 error:nil];
                if (![cmd isKindOfClass:NSDictionary.class]) break;
                if ([cmd[@"type"] isEqual:@"update_token"]) {
                    NSString *token = cmd[@"token"];
                    if (self.inputOnly || !self.room || !validString(token, 4096) ||
                        !check(@"update_token", [self.room updateToken:token])) break;
                    notify(@{@"type":@"token_updated"});
                    continue;
                }
                if (self.publish) break;
                if ([cmd[@"type"] isEqual:@"sealed_input"]) {
                    [self forwardInput:cmd[@"packet"]];
                    continue;
                }
                if (![cmd[@"type"] isEqual:@"keyframe"]) break;
                NSString *stream = self.stream;
                if (stream) check(@"request", [self.engine requestRemoteVideoKeyFrame:stream]);
            }
        }
        dispatch_async(dispatch_get_main_queue(), ^{
            [self close];
            dispatch_sync(outputQ, ^{});
            exit(0);
        });
    });
}
@end

int main(void) {
    @autoreleasepool {
        signal(SIGPIPE, SIG_IGN);
        outputFD = dup(STDOUT_FILENO);
        int nullFD = open("/dev/null", O_WRONLY);
        if (outputFD < 0 || nullFD < 0) return 1;
        dup2(nullFD, STDOUT_FILENO);
        dup2(nullFD, STDERR_FILENO);
        close(nullFD);
        outputQ = dispatch_queue_create("pac.rtc.output", DISPATCH_QUEUE_SERIAL);
        uint8_t type;
        NSData *packet = readPacket(&type);
        if (!packet || type != control) return 2;
        NSDictionary *config = [NSJSONSerialization JSONObjectWithData:packet options:0 error:nil];
        if (![config isKindOfClass:NSDictionary.class]) return 2;
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
        PACRTC *rtc = [PACRTC new];
        if (![rtc open:config]) {
            [rtc close];
            dispatch_sync(outputQ, ^{});
            return 2;
        }
        [rtc run];
        [NSApp run];
    }
    return 0;
}
