// State shared by the screen session and the virtual displays it may add. Weak definitions, so
// the session's native tests link without the virtual display code.
#include <stdatomic.h>
#include <stdint.h>
#import <Foundation/Foundation.h>

__attribute__((weak)) _Atomic int64_t pac_layout_expected_until;
__attribute__((weak)) _Atomic int pac_privacy_active;

static inline int64_t pac_layout_now(void) { return (int64_t)(NSProcessInfo.processInfo.systemUptime * 1000); }
// Call before PAC itself changes the displays: for a moment the share adopts the new layout
// instead of ending, and restarts a capture whose display went away.
static inline void pac_layout_expect(void) { atomic_store(&pac_layout_expected_until, pac_layout_now() + 6000); }
static inline int pac_layout_expected(void) { return pac_layout_now() < atomic_load(&pac_layout_expected_until); }
