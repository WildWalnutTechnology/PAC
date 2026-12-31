//go:build darwin && cgo

#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#include <string.h>

char *pac_windows_json(void) {
    @autoreleasepool {
        NSArray *info = CFBridgingRelease(CGWindowListCopyWindowInfo(
            kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
        if (!info) return NULL;
        pid_t me = getpid();
        NSMutableArray *rows = [NSMutableArray array];
        for (NSDictionary *w in info) {
            if ([w[(__bridge id)kCGWindowLayer] intValue] != 0) continue;
            if ([w[(__bridge id)kCGWindowAlpha] doubleValue] <= 0) continue;
            pid_t pid = [w[(__bridge id)kCGWindowOwnerPID] intValue];
            if (pid == me) continue;
            CGRect b;
            if (!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)w[(__bridge id)kCGWindowBounds], &b)) continue;
            if (b.size.width < 2 || b.size.height < 2) continue;
            [rows addObject:@{
                @"id": w[(__bridge id)kCGWindowNumber] ?: @0,
                @"app": w[(__bridge id)kCGWindowOwnerName] ?: @"",
                @"pid": @(pid),
                @"title": w[(__bridge id)kCGWindowName] ?: @"",
                @"x": @(b.origin.x), @"y": @(b.origin.y), @"w": @(b.size.width), @"h": @(b.size.height),
            }];
        }
        NSData *json = [NSJSONSerialization dataWithJSONObject:rows options:0 error:NULL];
        if (!json) return NULL;
        char *out = malloc(json.length + 1);
        if (!out) return NULL;
        memcpy(out, json.bytes, json.length);
        out[json.length] = 0;
        return out;
    }
}

static BOOL axFrame(AXUIElementRef window, CGRect *frame) {
    CFTypeRef pos = NULL, size = NULL;
    BOOL ok = AXUIElementCopyAttributeValue(window, kAXPositionAttribute, &pos) == kAXErrorSuccess &&
              AXUIElementCopyAttributeValue(window, kAXSizeAttribute, &size) == kAXErrorSuccess &&
              AXValueGetValue(pos, kAXValueCGPointType, &frame->origin) &&
              AXValueGetValue(size, kAXValueCGSizeType, &frame->size);
    if (pos) CFRelease(pos);
    if (size) CFRelease(size);
    return ok;
}

// 0: raised the matching window; 1: activated the app only; 2: the app is gone.
int pac_window_focus(int pid, double x, double y, double w, double h, const char *title) {
    @autoreleasepool {
        NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
        if (!app || app.terminated) return 2;
        AXUIElementRef element = AXUIElementCreateApplication(pid);
        AXUIElementSetAttributeValue(element, kAXFrontmostAttribute, kCFBooleanTrue);
        [app activateWithOptions:NSApplicationActivateAllWindows];
        NSString *wanted = [NSString stringWithUTF8String:title] ?: @"";
        CFArrayRef windows = NULL;
        int result = 1;
        if (AXUIElementCopyAttributeValue(element, kAXWindowsAttribute, (CFTypeRef *)&windows) == kAXErrorSuccess && windows) {
            AXUIElementRef best = NULL;
            for (CFIndex i = 0; i < CFArrayGetCount(windows); i++) {
                AXUIElementRef candidate = CFArrayGetValueAtIndex(windows, i);
                CGRect frame;
                if (!axFrame(candidate, &frame)) continue;
                if (fabs(frame.origin.x - x) > 2 || fabs(frame.origin.y - y) > 2 ||
                        fabs(frame.size.width - w) > 2 || fabs(frame.size.height - h) > 2) continue;
                CFTypeRef name = NULL;
                AXUIElementCopyAttributeValue(candidate, kAXTitleAttribute, &name);
                BOOL same = wanted.length == 0 || (name && [(__bridge NSString *)name isEqualToString:wanted]);
                if (name) CFRelease(name);
                if (same || !best) best = candidate;
                if (same) break;
            }
            if (best) {
                AXUIElementPerformAction(best, kAXRaiseAction);
                AXUIElementSetAttributeValue(best, kAXMainAttribute, kCFBooleanTrue);
                result = 0;
            }
            CFRelease(windows);
        }
        CFRelease(element);
        return result;
    }
}

// Only events that came through the HID system: hardware, and other tools posting at the HID tap.
double pac_seconds_since_input(void) {
    return CGEventSourceSecondsSinceLastEventType(kCGEventSourceStateHIDSystemState, kCGAnyInputEventType);
}

#define PAC_COUNT(...) countInput((const CGEventType[]){__VA_ARGS__, kCGEventNull})

static uint32_t countInput(const CGEventType *types) {
    uint32_t sum = 0;
    for (; *types != kCGEventNull; types++) {
        sum += CGEventSourceCounterForEventType(kCGEventSourceStateHIDSystemState, *types);
    }
    return sum;
}

void pac_input_counts(uint32_t *moves, uint32_t *buttons, uint32_t *keys, uint32_t *scrolls) {
    *moves = PAC_COUNT(kCGEventMouseMoved, kCGEventLeftMouseDragged, kCGEventRightMouseDragged, kCGEventOtherMouseDragged);
    *buttons = PAC_COUNT(kCGEventLeftMouseDown, kCGEventLeftMouseUp, kCGEventRightMouseDown, kCGEventRightMouseUp,
                         kCGEventOtherMouseDown, kCGEventOtherMouseUp);
    *keys = PAC_COUNT(kCGEventKeyDown, kCGEventKeyUp, kCGEventFlagsChanged);
    *scrolls = PAC_COUNT(kCGEventScrollWheel);
}
