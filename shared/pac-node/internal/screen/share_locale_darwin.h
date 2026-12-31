#import <Foundation/Foundation.h>

// Set once before the AppKit sharing loop starts. Only embedded catalogs are
// parsed here. Peer names, window titles and audio outputs stay literal.
static NSDictionary<NSString *, NSString *> *PACShareLabels;

char *pac_share_languages(void) {
    @autoreleasepool {
        return strdup([NSLocale.preferredLanguages componentsJoinedByString:@","].UTF8String);
    }
}

void pac_share_set_labels(const char *messages) {
    @autoreleasepool {
        NSData *data = [NSData dataWithBytes:messages length:strlen(messages)];
        PACShareLabels = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    }
}

static NSString *PACShareText(NSString *source) {
    return PACShareLabels[source] ?: source;
}
