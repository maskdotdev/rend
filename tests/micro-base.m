// Two fresh processes. Neither loads Blood, reads game data, draws, or shows a window.
#ifdef EMPTY_WINDOW
#import <AppKit/AppKit.h>
#include <libproc.h>
#include <stdio.h>
#include <unistd.h>

static uint64_t footprint(void) {
    struct rusage_info_v4 r;
    if (proc_pid_rusage(getpid(), RUSAGE_INFO_V4, (rusage_info_t *)&r)) _exit(1);
    return r.ri_phys_footprint;
}

int main(void) {
    @autoreleasepool {
        uint64_t start = footprint();
        NSApplication *app = NSApplication.sharedApplication;
        [app setActivationPolicy:NSApplicationActivationPolicyProhibited];
        [app finishLaunching];
        uint64_t launched = footprint();
        NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 960, 540)
                                                       styleMask:NSWindowStyleMaskBorderless
                                                         backing:NSBackingStoreBuffered defer:NO];
        if (!window || window.visible) return 1;
        window.releasedWhenClosed = NO;
        uint64_t opened = footprint();
        [window close];
        printf("{\"startBytes\":%llu,\"launchedBytes\":%llu,\"emptyWindowBytes\":%llu}\n",
               start, launched, opened);
    }
}
#else
// Link with libSystem only. Measure from outside with time(1).
int main(void) { return 0; }
#endif
