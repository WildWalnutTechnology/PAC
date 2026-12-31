//go:build darwin && cgo

#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#include <string.h>

extern const char *pac_desktop_state(void);

// PAC pointer events also reset the HID idle clock. Only the read-only check
// may wait for quiet. Never hold a login entry while waiting for input to stop.
static BOOL loginDesktop(BOOL preflight) {
    const NSTimeInterval deadline = NSProcessInfo.processInfo.systemUptime + 3.0;
    for (;;) {
        if (!CGPreflightScreenCaptureAccess() || !CGPreflightPostEventAccess() ||
            !AXIsProcessTrusted() || strcmp(pac_desktop_state(), "locked") != 0) return NO;
        double quiet = CGEventSourceSecondsSinceLastEventType(
            kCGEventSourceStateHIDSystemState, kCGAnyInputEventType);
        if (quiet >= 1.0) return YES;
        NSTimeInterval remaining = deadline - NSProcessInfo.processInfo.systemUptime;
        if (!preflight || remaining <= 0) return NO;
        [NSThread sleepForTimeInterval:MIN(0.1, remaining)];
    }
}

static id loginAttribute(AXUIElementRef element, CFStringRef name) {
    CFTypeRef value = NULL;
    if (AXUIElementCopyAttributeValue(element, name, &value) != kAXErrorSuccess) return nil;
    return CFBridgingRelease(value);
}

// Only Apple's system login process can receive the owner's entry. A browser,
// a screen saver or an app presenting its own password dialog is never a target.
static BOOL loginProcess(AXUIElementRef field) {
    pid_t pid = 0;
    if (AXUIElementGetPid(field, &pid) != kAXErrorSuccess || pid <= 0) return NO;
    NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
    return [app.bundleIdentifier isEqualToString:@"com.apple.loginwindow"] &&
           [app.executableURL.path isEqualToString:@"/System/Library/CoreServices/loginwindow.app/Contents/MacOS/loginwindow"];
}

static id focusedLoginField(AXUIElementRef system) {
    id item = loginAttribute(system, kAXFocusedUIElementAttribute);
    if (!item || CFGetTypeID((__bridge CFTypeRef)item) != AXUIElementGetTypeID()) return nil;
    AXUIElementRef field = (__bridge AXUIElementRef)item;
    if (!loginProcess(field) ||
        ![loginAttribute(field, kAXRoleAttribute) isEqual:(__bridge id)kAXTextFieldRole] ||
        ![loginAttribute(field, kAXSubroleAttribute) isEqual:(__bridge id)kAXSecureTextFieldSubrole] ||
        ![loginAttribute(field, kAXEnabledAttribute) isEqual:@YES] ||
        ![loginAttribute(field, kAXFocusedAttribute) isEqual:@YES]) return nil;
    return item;
}

// Passing no bytes is the read-only preflight. The write and confirm target the
// same AX object. Never post global key events, read the field or use paste.
int pac_login_field(const void *bytes, size_t length) {
    @autoreleasepool {
        if (!loginDesktop(!bytes && length == 0)) return 0;
        // Keep the owners of both borrowed AX references alive through cleanup.
        __attribute__((objc_precise_lifetime)) id system = CFBridgingRelease(AXUIElementCreateSystemWide());
        if (!system) return 0;
        AXUIElementRef root = (__bridge AXUIElementRef)system;
        __attribute__((objc_precise_lifetime)) id item = focusedLoginField(root);
        if (!item) return 0;
        AXUIElementRef field = (__bridge AXUIElementRef)item;
        // Do not overwrite a partially entered password. Some secure fields
        // omit this metadata entirely. Never ask them for their actual value.
        id count = loginAttribute(field, kAXNumberOfCharactersAttribute);
        if (count && ![count isEqual:@0]) return 0;
        Boolean writable = false;
        CFArrayRef actions = NULL;
        if (AXUIElementIsAttributeSettable(field, kAXValueAttribute, &writable) != kAXErrorSuccess ||
            !writable || AXUIElementCopyActionNames(field, &actions) != kAXErrorSuccess) return 0;
        NSArray *names = CFBridgingRelease(actions);
        if (![names containsObject:(__bridge id)kAXConfirmAction]) return 0;
        if (!bytes) return length == 0;
        NSString *value = [[NSString alloc] initWithBytes:bytes length:length encoding:NSUTF8StringEncoding];
        if (!value.length || !loginDesktop(NO) || ![item isEqual:focusedLoginField(root)]) return 0;
        AXError write = AXUIElementSetAttributeValue(field, kAXValueAttribute, (__bridge CFStringRef)value);
        if (write == kAXErrorSuccess && loginDesktop(NO) && [item isEqual:focusedLoginField(root)] &&
            AXUIElementPerformAction(field, kAXConfirmAction) == kAXErrorSuccess) return 1;
        // A timed-out write can still have taken effect. Clear only the original
        // secure field, even after a focus change. Never fall back to keystrokes.
        if (write == kAXErrorSuccess || write == kAXErrorCannotComplete)
            AXUIElementSetAttributeValue(field, kAXValueAttribute, CFSTR(""));
        return 0;
    }
}
