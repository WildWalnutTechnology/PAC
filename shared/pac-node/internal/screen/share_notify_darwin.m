//go:build darwin && cgo

#import <Foundation/Foundation.h>

void pac_post_grant_revoked(const char *key) {
    @autoreleasepool {
        [NSDistributedNotificationCenter.defaultCenter postNotificationName:@"com.personalagentcomputer.pac-node.screen-grant-revoked"
            object:@(key) userInfo:nil deliverImmediately:YES];
    }
}
