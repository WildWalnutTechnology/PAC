// Plain C: shared by the cgo preamble in share_darwin.go and the Objective-C session.
#include <stdint.h>

typedef struct {
    uint64_t seq;        // bumps when the encoded stream changes
    uint32_t display;    // CGDirectDisplayID; 0 = main display
    int32_t width;       // encoded frame size; 0 = protocol 1 sizing (points, long edge 1440)
    int32_t height;
    int32_t fps;
    int32_t codec;       // 0 = JPEG, 1 = H.264, or HEVC when hevc is set
    int32_t hevc;        // 1 = 4:2:0, 2 = 4:4:4, 3 = HDR10 (PQ)
    int32_t privacy;     // the controller wants the local screen covered
    double quality;      // JPEG quality 0..1
    int32_t bitrate;     // kbit/s, for codecs with rate control
    int32_t idle_credit_ms; // idle time whose bits the next picture may use; 0 = one frame interval
    int32_t max_bytes;   // larger encoded frames are dropped
    int32_t control;     // status indicator: keyboard and mouse allowed
    int32_t shows_cursor; // bake the local cursor into the captured picture
    uint64_t keyframe;   // bumps on each keyframe request
    uint64_t audio_id;   // zero while muted, a new id for each start
    uint64_t microphone_id; // playback only; independent of ScreenCaptureKit
    uint32_t window;     // CGWindowID of the only window captured; 0 = the whole display
    int32_t owned_virtual; // PAC's own fixed 60 Hz display
} pac_share_config;

enum { PAC_SHARE_HEVC_444 = 2, PAC_SHARE_HEVC_HDR = 3 };

// How the live capture follows the wanted configuration. Pure functions, so the
// rules can be tested without a display (testdata/share_plan.c).

// The pixel format captured for a codec: H.264 takes YUV 4:2:0 straight from the capture (the
// conversion happens on the GPU during capture instead of in the encoder); JPEG takes BGRA. So does
// HEVC 4:4:4: ScreenCaptureKit has no 8-bit 4:4:4 output (SCStream.h lists BGRA, l10r, 420v, 420f,
// xf44, x420 and RGhA), so the encoder converts it.
static inline int pac_share_capture_yuv(pac_share_config c) { return c.codec == 1 && c.hevc != PAC_SHARE_HEVC_444; }

static inline int pac_share_capture_hdr(pac_share_config c) { return c.codec == 1 && c.hevc == PAC_SHARE_HEVC_HDR; }

// How far one picture advances the encoder's clock, in microseconds. idle is the time since the
// previous picture, or since one last had to be skipped: rate control then has that much time's
// worth of bits for a page that changes after a pause. The credit bounds the size of that picture.
// Half a frame interval keeps timestamps increasing when samples arrive close together.
static inline int64_t pac_share_clock_step_us(int64_t idle, int fps, int credit_ms) {
    int64_t interval = 1000000 / (fps > 0 ? fps : 1);
    int64_t most = credit_ms * (int64_t)1000 > interval ? credit_ms * (int64_t)1000 : interval;
    if (idle < interval / 2) return interval / 2;
    return idle < most ? idle : most;
}

// PAC virtual displays have a single 60 Hz refresh rate. A strict 1/60 s
// minimum makes ScreenCaptureKit skip refreshes that arrive slightly early.
// Leave headroom for jitter without changing the encoder or the requested FPS.
static inline int pac_share_capture_fps(pac_share_config c) {
    if (c.owned_virtual && c.display && !c.window && pac_share_capture_yuv(c) && !c.hevc && c.fps == 60) return 120;
    return c.fps > 0 ? c.fps : 1;
}

// Whether two configurations capture the same thing: display, size, frame rate, cursor and pixel
// format. Quality, bitrate, idle credit and keyframe requests act at encode time and need no new capture.
static inline int pac_share_same_capture(pac_share_config a, pac_share_config b) {
    return a.display == b.display && a.window == b.window && a.width == b.width && a.height == b.height && a.fps == b.fps &&
           pac_share_capture_fps(a) == pac_share_capture_fps(b) &&
           a.shows_cursor == b.shows_cursor && a.audio_id == b.audio_id &&
           pac_share_capture_yuv(a) == pac_share_capture_yuv(b) && pac_share_capture_hdr(a) == pac_share_capture_hdr(b);
}

enum { PAC_SHARE_PLAN_NONE = 0, PAC_SHARE_PLAN_UPDATE = 1, PAC_SHARE_PLAN_SWITCH = 2 };

enum { PAC_SHARE_STOP, PAC_SHARE_RETRY_SILENT, PAC_SHARE_WAIT_FOR_FALLBACK };

// Only recover a failed optional change. In particular, never keep a stream
// running when its display is uncertain or the system refused to stop audio.
static inline int pac_share_failed_update(pac_share_config target, pac_share_config have) {
    if (target.display != have.display) return PAC_SHARE_STOP;
    if (target.audio_id != have.audio_id) return target.audio_id ? PAC_SHARE_RETRY_SILENT : PAC_SHARE_STOP;
    if ((target.fps > 60 && target.fps != have.fps) || (target.codec == 0 && target.quality == 1.0) ||
        (target.codec == 1 && target.hevc == PAC_SHARE_HEVC_444) || pac_share_capture_hdr(target))
        return PAC_SHARE_WAIT_FOR_FALLBACK;
    return PAC_SHARE_STOP;
}

// What to do to bring the capture (have) to the wanted configuration. One change at a
// time: while busy, wait; once it completes, plan again against the latest want.
static inline int pac_share_plan(pac_share_config want, pac_share_config have, int busy) {
    if (busy || pac_share_same_capture(want, have)) return PAC_SHARE_PLAN_NONE;
    if (want.display != have.display || want.window != have.window) return PAC_SHARE_PLAN_SWITCH;
    if (want.width <= 0 || want.height <= 0) return PAC_SHARE_PLAN_NONE; // protocol 1 sizing never changes
    return PAC_SHARE_PLAN_UPDATE;
}

// The Seq a frame carries: the wanted one once the capture matches it, otherwise the
// Seq of the configuration the capture really follows.
static inline uint64_t pac_share_frame_seq(pac_share_config want, pac_share_config have) {
    return pac_share_same_capture(want, have) ? want.seq : have.seq;
}

// Whether a captured buffer belongs to the current capture: no change in flight, of the
// captured size, and once a display switch occurred (since > 0) carrying a real display
// timestamp (shown > 0) at or after since so delayed/timestamp-less old frames are dropped.
static inline int pac_share_frame_current(int busy, uint64_t shown, uint64_t since,
                                          int width, int height, int captureWidth, int captureHeight) {
    if (busy || width != captureWidth || height != captureHeight) return 0;
    if (since > 0) return shown > 0 && shown >= since;
    return 1;
}

// How long to wait before capturing again after macOS interrupted the capture, given the
// restarts so far without a new sample; -1 gives up. The wait lets a snapshot finish first.
static inline int64_t pac_share_restart_delay_ms(int restarts) {
    if (restarts >= 6) return -1;
    return 250 * (int64_t)(restarts + 1);
}
