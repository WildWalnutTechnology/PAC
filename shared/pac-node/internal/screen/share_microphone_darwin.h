// Playback only. Never open an input device or change the system route.
#import <AudioToolbox/AudioToolbox.h>
#import <CoreAudio/CoreAudio.h>
#include <stdatomic.h>

enum { PACMicBytes = 960, PACMicBuffers = 3 };

@interface PACMicRoute : NSObject
@property(nonatomic) AudioDeviceID device;
@property(nonatomic) AudioDeviceID defaultDevice;
@property(nonatomic, copy) NSString *uid;
@property(nonatomic, copy) NSString *name;
@end
@implementation PACMicRoute
@end

static AudioObjectPropertyAddress PACMicProperty(AudioObjectPropertySelector key, AudioObjectPropertyScope scope) {
    return (AudioObjectPropertyAddress){key, scope, kAudioObjectPropertyElementMain};
}

static UInt32 PACMicNumber(AudioObjectID object, AudioObjectPropertySelector key) {
    AudioObjectPropertyAddress address = PACMicProperty(key, kAudioObjectPropertyScopeGlobal);
    UInt32 value = 0, size = sizeof(value);
    return AudioObjectGetPropertyData(object, &address, 0, NULL, &size, &value) == noErr ? value : 0;
}

static NSString *PACMicString(AudioObjectID object, AudioObjectPropertySelector key) {
    AudioObjectPropertyAddress address = PACMicProperty(key, kAudioObjectPropertyScopeGlobal);
    CFStringRef value = NULL;
    UInt32 size = sizeof(value);
    if (AudioObjectGetPropertyData(object, &address, 0, NULL, &size, &value) != noErr) return nil;
    return CFBridgingRelease(value);
}

static BOOL PACMicHasOutput(AudioDeviceID device) {
    AudioObjectPropertyAddress address = PACMicProperty(kAudioDevicePropertyStreams, kAudioObjectPropertyScopeOutput);
    UInt32 size = 0;
    return device && PACMicNumber(device, kAudioDevicePropertyDeviceIsAlive) &&
        AudioObjectGetPropertyDataSize(device, &address, 0, NULL, &size) == noErr && size >= sizeof(AudioStreamID);
}

static NSArray<PACMicRoute *> *PACMicOutputs(void) {
    AudioObjectPropertyAddress address = PACMicProperty(kAudioHardwarePropertyDevices, kAudioObjectPropertyScopeGlobal);
    AudioDeviceID devices[256];
    UInt32 size = 0;
    if (AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &address, 0, NULL, &size) != noErr ||
        size == 0 || size > sizeof(devices) ||
        AudioObjectGetPropertyData(kAudioObjectSystemObject, &address, 0, NULL, &size, devices) != noErr ||
        size > sizeof(devices)) return @[];
    AudioDeviceID current = PACMicNumber(kAudioObjectSystemObject, kAudioHardwarePropertyDefaultOutputDevice);
    NSMutableArray *result = [NSMutableArray array];
    for (NSUInteger i = 0; i < size / sizeof(AudioDeviceID); i++) {
        AudioDeviceID device = devices[i];
        if (!PACMicHasOutput(device)) continue;
        PACMicRoute *route = [PACMicRoute new];
        route.device = device;
        route.defaultDevice = current;
        route.uid = PACMicString(device, kAudioDevicePropertyDeviceUID);
        route.name = PACMicString(device, kAudioObjectPropertyName);
        if (route.uid.length && route.name.length) [result addObject:route];
    }
    return result;
}

@protocol PACMicSink <NSObject>
- (BOOL)play:(NSData *)pcm;
- (BOOL)mute;
- (void)close;
@end

// The AudioQueue completion block owns just this bounded buffer pool. It
// never calls the main thread, accesses a session or waits for the network.
@interface PACMicPool : NSObject {
    AudioQueueBufferRef _buffers[PACMicBuffers];
    unsigned _count;
}
@end
@implementation PACMicPool
- (void)put:(AudioQueueBufferRef)buffer {
    @synchronized (self) {
        if (_count < PACMicBuffers) _buffers[_count++] = buffer;
    }
}
- (AudioQueueBufferRef)take {
    @synchronized (self) { return _count ? _buffers[--_count] : NULL; }
}
@end

@interface PACMicPlayer : NSObject <PACMicSink> {
    AudioQueueRef _queue;
    PACMicPool *_pool;
    AudioObjectPropertyListenerBlock _changed;
    AudioObjectID _objects[5];
    AudioObjectPropertyAddress _properties[5];
    unsigned _watches;
    BOOL _playing;
    NSTimeInterval _last;
}
@end

@implementation PACMicPlayer
- (BOOL)watch:(AudioObjectID)device address:(AudioObjectPropertyAddress)address optional:(BOOL)optional {
    if (optional && !AudioObjectHasProperty(device, &address)) return YES;
    if (_watches >= 5 || AudioObjectAddPropertyListenerBlock(device, &address, dispatch_get_main_queue(), _changed) != noErr) return NO;
    _objects[_watches] = device;
    _properties[_watches++] = address;
    return YES;
}

// All route changes revoke this grant. A selected virtual output disappearing
// must never cause a fallback to speakers. Bind and check its exact UID before
// enqueuing even the first sample.
- (BOOL)prepare:(PACMicRoute *)route revoked:(dispatch_block_t)revoked {
    AudioDeviceID device = route.device;
    if (!device || !route.uid.length || !route.defaultDevice) return NO;
    _changed = ^(UInt32 count, const AudioObjectPropertyAddress *changes) { revoked(); };
    if (![self watch:kAudioObjectSystemObject address:PACMicProperty(kAudioHardwarePropertyDefaultOutputDevice, kAudioObjectPropertyScopeGlobal) optional:NO] ||
        ![self watch:device address:PACMicProperty(kAudioDevicePropertyDeviceIsAlive, kAudioObjectPropertyScopeGlobal) optional:NO] ||
        ![self watch:device address:PACMicProperty(kAudioDevicePropertyStreams, kAudioObjectPropertyScopeOutput) optional:NO] ||
        ![self watch:device address:PACMicProperty(kAudioDevicePropertyDataSource, kAudioObjectPropertyScopeOutput) optional:YES] ||
        ![self watch:device address:PACMicProperty(kAudioDevicePropertyJackIsConnected, kAudioObjectPropertyScopeOutput) optional:YES]) return NO;
    if (PACMicNumber(kAudioObjectSystemObject, kAudioHardwarePropertyDefaultOutputDevice) != route.defaultDevice ||
        !PACMicHasOutput(device) || ![PACMicString(device, kAudioDevicePropertyDeviceUID) isEqual:route.uid]) return NO;

    AudioStreamBasicDescription format = {
        .mSampleRate = 24000, .mFormatID = kAudioFormatLinearPCM,
        .mFormatFlags = kLinearPCMFormatFlagIsSignedInteger | kLinearPCMFormatFlagIsPacked,
        .mBytesPerPacket = 2, .mFramesPerPacket = 1, .mBytesPerFrame = 2,
        .mChannelsPerFrame = 1, .mBitsPerChannel = 16,
    };
    PACMicPool *pool = _pool = [PACMicPool new];
    if (AudioQueueNewOutputWithDispatchQueue(&_queue, &format, 0, dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0),
            ^(AudioQueueRef queue, AudioQueueBufferRef buffer) { [pool put:buffer]; }) != noErr) return NO;
    CFStringRef uid = (__bridge CFStringRef)route.uid;
    if (AudioQueueSetProperty(_queue, kAudioQueueProperty_CurrentDevice, &uid, sizeof(uid)) != noErr) return NO;
    CFStringRef bound = NULL;
    UInt32 size = sizeof(bound);
    if (AudioQueueGetProperty(_queue, kAudioQueueProperty_CurrentDevice, &bound, &size) != noErr || !bound || !CFEqual(uid, bound)) return NO;
    for (int i = 0; i < PACMicBuffers; i++) {
        AudioQueueBufferRef buffer = NULL;
        if (AudioQueueAllocateBuffer(_queue, PACMicBytes, &buffer) != noErr) return NO;
        [pool put:buffer];
    }
    return YES;
}

- (BOOL)play:(NSData *)pcm {
    if (!_queue || pcm.length != PACMicBytes) return NO;
    NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
    if (_playing && now - _last > 0.12 && ![self mute]) return NO;
    AudioQueueBufferRef buffer = [_pool take];
    if (!buffer) return YES; // device backpressure: drop, never build up a second queue
    memcpy(buffer->mAudioData, pcm.bytes, PACMicBytes);
    buffer->mAudioDataByteSize = PACMicBytes;
    if (AudioQueueEnqueueBuffer(_queue, buffer, 0, NULL) != noErr) return NO;
    if (!_playing && AudioQueueStart(_queue, NULL) != noErr) return NO;
    _playing = YES;
    _last = now;
    return YES;
}

- (BOOL)mute {
    if (!_playing) return YES;
    _playing = NO;
    return AudioQueueStop(_queue, true) == noErr;
}

- (void)close {
    [self mute];
    if (_queue) {
        AudioQueueDispose(_queue, true);
        _queue = NULL;
    }
    while (_watches) {
        unsigned i = --_watches;
        AudioObjectRemovePropertyListenerBlock(_objects[i], &_properties[i], dispatch_get_main_queue(), _changed);
    }
    _changed = nil;
    _pool = nil;
}
- (void)dealloc { [self close]; }
@end
