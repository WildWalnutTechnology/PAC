//go:build darwin && cgo

#import <AppKit/AppKit.h>
#include <stdlib.h>
#include <string.h>

// http://nspasteboard.org: password managers mark what clipboard tools must not keep or forward.
static BOOL concealed(NSPasteboard *board) {
    NSArray<NSPasteboardType> *types = board.types;
    return [types containsObject:@"org.nspasteboard.ConcealedType"] ||
           [types containsObject:@"org.nspasteboard.TransientType"];
}

long pac_clipboard_change_count(void) {
    @autoreleasepool { return (long)NSPasteboard.generalPasteboard.changeCount; }
}

// 0: text in *text; 1: concealed or transient; 2: no text.
int pac_clipboard_read(char **text, long *length, long *count) {
    @autoreleasepool {
        NSPasteboard *board = NSPasteboard.generalPasteboard;
        *text = NULL;
        *length = 0;
        *count = (long)board.changeCount;
        if (concealed(board)) return 1;
        NSString *string = [board stringForType:NSPasteboardTypeString];
        if (!string.length) return 2;
        NSData *utf8 = [string dataUsingEncoding:NSUTF8StringEncoding];
        if (!utf8) return 2;
        *text = malloc(utf8.length + 1);
        if (!*text) return -1;
        memcpy(*text, utf8.bytes, utf8.length);
        (*text)[utf8.length] = 0;
        *length = (long)utf8.length;
        return 0;
    }
}

long pac_clipboard_write(const char *text, long length) {
    @autoreleasepool {
        NSString *string = [[NSString alloc] initWithBytes:text length:(NSUInteger)length encoding:NSUTF8StringEncoding];
        if (!string) return -1;
        NSPasteboard *board = NSPasteboard.generalPasteboard;
        [board clearContents];
        if (![board setString:string forType:NSPasteboardTypeString]) return -1;
        return (long)board.changeCount;
    }
}
