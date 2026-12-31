#import <CoreMedia/CoreMedia.h>
#include <math.h>

enum { PACAudioSampleRate = 24000, PACAudioMaxSamples = 2048 };

// ScreenCaptureKit supplies a mono buffer. Fail closed on unexpected formats.
static inline size_t PACSharePCM16(CMSampleBufferRef sample, int16_t *pcm) {
    if (!sample || !CMSampleBufferIsValid(sample) || !CMSampleBufferDataIsReady(sample)) return 0;
    CMAudioFormatDescriptionRef format = CMSampleBufferGetFormatDescription(sample);
    if (!format || CMFormatDescriptionGetMediaType(format) != kCMMediaType_Audio) return 0;
    const AudioStreamBasicDescription *asbd = CMAudioFormatDescriptionGetStreamBasicDescription(format);
    if (!asbd || asbd->mFormatID != kAudioFormatLinearPCM || asbd->mChannelsPerFrame != 1 ||
        asbd->mSampleRate != PACAudioSampleRate || (asbd->mFormatFlags & kAudioFormatFlagIsBigEndian)) return 0;
    BOOL isFloat = (asbd->mFormatFlags & kAudioFormatFlagIsFloat) != 0;
    if (!isFloat && !(asbd->mFormatFlags & kAudioFormatFlagIsSignedInteger)) return 0;
    size_t width = isFloat ? sizeof(float) : sizeof(int16_t);
    if (asbd->mBytesPerFrame != width || asbd->mBitsPerChannel != width * 8) return 0;
    CMItemCount count = CMSampleBufferGetNumSamples(sample);
    if (count < 1 || count > PACAudioMaxSamples) return 0;
    AudioBufferList list = {0};
    CMBlockBufferRef retained = NULL;
    OSStatus status = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(sample, NULL, &list,
        sizeof(list), NULL, NULL, kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment, &retained);
    size_t bytes = 0;
    if (status == noErr && list.mNumberBuffers == 1 && list.mBuffers[0].mNumberChannels == 1 &&
        list.mBuffers[0].mData && list.mBuffers[0].mDataByteSize == (size_t)count * width) {
        bytes = count * sizeof(int16_t);
        if (isFloat) {
            const float *src = list.mBuffers[0].mData;
            for (CMItemCount i = 0; i < count; i++) {
                float f = isfinite(src[i]) ? src[i] : 0;
                pcm[i] = (int16_t)lrintf(fminf(32767, fmaxf(-32768, f * 32768)));
            }
        } else {
            memcpy(pcm, list.mBuffers[0].mData, bytes);
        }
    }
    if (retained) CFRelease(retained);
    return bytes;
}
