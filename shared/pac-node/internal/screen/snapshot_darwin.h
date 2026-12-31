#include <CoreGraphics/CoreGraphics.h>

enum {
    PAC_SNAPSHOT_OK,
    PAC_SNAPSHOT_FALLBACK,
    PAC_SNAPSHOT_DENIED,
    PAC_SNAPSHOT_DISPLAY_GONE,
    PAC_SNAPSHOT_BLANK,
    PAC_SNAPSHOT_FAILED,
};

int pac_agent_desktop_unlocked(void);
// A JPEG with the pointer or, with pixels set, packed BGRA rows without it.
CFDataRef pac_snapshot(CGDirectDisplayID display, size_t width, size_t height, int pixels, int *status) CF_RETURNS_RETAINED;
