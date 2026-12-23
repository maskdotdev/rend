// Exercise the window's event translation without showing a window or posting input to the desktop.
#include "../platform/native/macos/window.m"

#define CHECK(x) do { if (!(x)) { fprintf(stderr, "mac-window.m:%d: %s\n", __LINE__, #x); exit(1); } } while (0)

uint32_t rp_show(void) { CHECK(false); return 0; } // No frame is needed.

static void click(CGFloat x, CGFloat y, bool press) {
    NSEvent *e = [NSEvent mouseEventWithType:press ? NSEventTypeLeftMouseDown : NSEventTypeLeftMouseUp
                  location:NSMakePoint(x, y) modifierFlags:0 timestamp:0 windowNumber:window.windowNumber
                  context:nil eventNumber:0 clickCount:1 pressure:1];
    if (press) [stage mouseDown:e];
    else [stage mouseUp:e];
}

static void key(NSString *label, uint16_t code, NSEventModifierFlags flags, bool repeat, bool down) {
    on_key([NSEvent keyEventWithType:down ? NSEventTypeKeyDown : NSEventTypeKeyUp location:NSZeroPoint
              modifierFlags:flags timestamp:0 windowNumber:window.windowNumber context:nil characters:label
              charactersIgnoringModifiers:label isARepeat:repeat keyCode:code]);
}

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        NSRect square = NSMakeRect(0, 0, 960, 960);
        window = [[NSWindow alloc] initWithContentRect:square styleMask:NSWindowStyleMaskBorderless
                                               backing:NSBackingStoreBuffered defer:NO];
        window.releasedWhenClosed = NO;
        stage = [[Stage alloc] initWithFrame:square];
        window.contentView = stage;
        dispatching = true;
        click(480, 920, true);
        click(480, 210, true);
        CHECK(!pending_count); // Both black bars, including the exclusive bottom edge.
        click(480, 750, true);
        click(480, 40, false);
        CHECK(pending_count == 2 && take() == RP_MOUSE_DOWN && take() == RP_MOUSE_UP);
        [window setContentSize:NSMakeSize(1440, 540)];
        click(80, 270, true);
        click(1200, 270, true);
        CHECK(!pending_count);
        click(240, 270, true);
        CHECK(pending_count == 1 && take() == RP_MOUSE_DOWN);

        key(@" ", kVK_Space, 0, true, true);
        key(@"r", kVK_ANSI_R, NSEventModifierFlagCommand, false, true);
        key(@"p", kVK_ANSI_R, 0, false, true);
        CHECK(!pending_count);
        key(@"R", kVK_ANSI_O, NSEventModifierFlagShift, false, true); // Dvorak
        key(@" ", kVK_Space, 0, false, true);
        key(@" ", kVK_Space, NSEventModifierFlagCommand, false, false);
        CHECK(pending_count == 3 && take() == RP_RESTART && take() == RP_SPACE_DOWN && take() == RP_SPACE_UP);

        // Coalescing damage must retain the order of the last press and release.
        tell(RP_UP_DOWN);
        tell(RP_UP_UP);
        tell(RP_DAMAGE);
        tell(RP_UP_DOWN);
        for (int i = 0; i < 1000; ++i) tell(RP_DAMAGE);
        CHECK(pending_count == 3 && take() == RP_UP_UP && take() == RP_UP_DOWN && take() == RP_DAMAGE);
        [window close];
        puts("macOS window input passed");
    }
}
