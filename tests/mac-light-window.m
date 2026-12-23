// The light window's own input, sizes and teardown. Nothing is shown or posted to the desktop.
#include "../platform/native/macos/window.m"
#import <objc/runtime.h>

#define CHECK(x) do { if (!(x)) { fprintf(stderr, "mac-light-window.m:%d: %s\n", __LINE__, #x); exit(1); } } while (0)

static int hides, resizes, closes;
static bool attach_fails;
static NSPoint pointer;

uint32_t rp_show(void) { CHECK(false); return 0; }
int light_attach(NSView *view, char *err) {
    CHECK(view && !view.window);
    if (attach_fails) snprintf(err, REND_ERROR, "no surface");
    return !attach_fails;
}
void light_resize(void) { resizes++; }
int light_open(const char *path, char *err) { (void)path, (void)err; return 1; }
int light_present(const uint32_t *frame, char *err) { (void)frame, (void)err; return 1; }
void light_close(void) { closes++; }

static void fake_hide(id self, SEL name, id sender) { (void)self, (void)name, (void)sender; hides++; }
static NSPoint fake_pointer(id self, SEL name) { (void)self, (void)name; return pointer; }

static void key(NSString *label, uint16_t code, NSEventModifierFlags flags, bool repeat, bool down) {
    on_key([NSEvent keyEventWithType:down ? NSEventTypeKeyDown : NSEventTypeKeyUp location:NSZeroPoint
              modifierFlags:flags timestamp:0 windowNumber:window.windowNumber context:nil characters:label
              charactersIgnoringModifiers:label isARepeat:repeat keyCode:code]);
}
static void command(NSString *label) { key(label, kVK_ANSI_X, NSEventModifierFlagCommand, false, true); }

static NSEvent *mouse(NSEventType type, CGFloat x, CGFloat y, NSEventModifierFlags flags) {
    return [NSEvent mouseEventWithType:type location:NSMakePoint(x, y) modifierFlags:flags timestamp:0
                          windowNumber:window.windowNumber context:nil eventNumber:0 clickCount:1 pressure:1];
}

static void check_fit(void) {
    NSRect laptop = NSMakeRect(0, 60, 1512, 885);
    CHECK(NSEqualSizes(fit_frame(FIRST_STEPS, NSZeroPoint, laptop).size, NSMakeSize(960, 540)));
    CHECK(NSEqualSizes(fit_frame(6, NSZeroPoint, NSMakeRect(0, 0, 1100, 700)).size, NSMakeSize(960, 540)));
    CHECK(NSEqualSizes(fit_frame(6, NSZeroPoint, NSMakeRect(0, 0, 1024, 480)).size, NSMakeSize(640, 360)));
    CHECK(NSEqualSizes(fit_frame(-3, NSZeroPoint, laptop).size, NSMakeSize(320, 180)));
    CHECK(NSEqualSizes(fit_frame(6, NSZeroPoint, NSZeroRect).size, NSMakeSize(320, 180))); // No display at all.
    NSRect left = NSMakeRect(-1920, -200, 1920, 1055); // A second display, below and to the left.
    for (int steps = 2; steps < 12; steps++)
        for (int x = -4000; x <= 4000; x += 500)
            for (int y = -3000; y <= 3000; y += 500) {
                NSRect f = fit_frame(steps, NSMakePoint(x + 0.5, y), left);
                CHECK(NSContainsRect(left, f) && f.size.width * STAGE_H == f.size.height * STAGE_W);
                CHECK(NSEqualRects(fit_frame(steps, NSMakePoint(NSMidX(f), NSMidY(f)), left), f)); // Settles.
            }
}

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        method_setImplementation(class_getInstanceMethod(NSApplication.class, @selector(hide:)), (IMP)fake_hide);
        method_setImplementation(class_getClassMethod(NSEvent.class, @selector(mouseLocation)), (IMP)fake_pointer);
        check_fit();

        char err[REND_ERROR] = "";
        attach_fails = true;
        CHECK(!open_stage(@"Sunskip", err) && !strcmp(err, "no surface") && !window.visible);
        window_close();
        CHECK(!window && !stage && closes == 1);

        host = [Host new];
        window = make_window(NSMakeRect(0, 0, 1512, 885));
        window.releasedWhenClosed = NO;
        CHECK(window.canBecomeKeyWindow && window.canBecomeMainWindow && window.styleMask == NSWindowStyleMaskBorderless);
        stage = [[Stage alloc] initWithFrame:window.frame];
        window.contentView = stage;
        window.delegate = host;
        dispatching = true;

        // A real menu makes a borderless window discoverable even without the shortcuts.
        open_menus(@"Sunskip");
        NSMenu *view = [NSApp.mainMenu itemWithTitle:@"Window"].submenu;
        CHECK(view && [view itemWithTitle:@"Larger"].target == host && [view itemWithTitle:@"Smaller"].target == host);
        CHECK([[view itemWithTitle:@"Close"].keyEquivalent isEqualToString:@"w"]);
        CHECK([view itemWithTitle:@"Center"].target == host);

        // Closing, hiding and what must not count as either.
        command(@"q");
        CHECK(pending_count == 1 && take() == RP_QUIT);
        command(@"W"); // Caps Lock
        CHECK(pending_count == 1 && take() == RP_QUIT);
        key(@"\x1b", kVK_Escape, 0, false, true);
        CHECK(pending_count == 1 && take() == RP_QUIT);
        command(@"h");
        CHECK(hides == 1 && !pending_count);
        command(@"r");
        command(@" ");
        command(@"");
        key(@"q", kVK_ANSI_Q, 0, false, true);
        key(@"q", kVK_ANSI_Q, NSEventModifierFlagCommand, false, false);
        key(@"q", kVK_ANSI_Q, NSEventModifierFlagCommand, true, true);
        key(@"q", kVK_ANSI_Q, NSEventModifierFlagCommand | NSEventModifierFlagControl, false, true);
        key(@"\x1b", kVK_Escape, NSEventModifierFlagOption, false, true);
        CHECK(hides == 1 && !pending_count);
        key(@" ", kVK_Space, 0, false, true);
        key(@"r", kVK_ANSI_R, 0, false, true);
        CHECK(pending_count == 2 && take() == RP_SPACE_DOWN && take() == RP_RESTART);

        // Drags move the window and never reach the game.
        NSPoint start = window.frame.origin;
        [stage rightMouseDown:mouse(NSEventTypeRightMouseDown, 100, 50, 0)];
        pointer = NSMakePoint(start.x + 130, start.y + 70);
        [stage rightMouseDragged:mouse(NSEventTypeRightMouseDragged, 0, 0, 0)];
        CHECK(NSEqualPoints(window.frame.origin, NSMakePoint(start.x + 30, start.y + 20)) && !pending_count);
        sync_display(); // A display change in the middle leaves the drag alone.
        CHECK(dragging);
        [stage rightMouseUp:mouse(NSEventTypeRightMouseUp, 0, 0, 0)];
        pointer = NSMakePoint(900, 700);
        [stage rightMouseDragged:mouse(NSEventTypeRightMouseDragged, 0, 0, 0)];
        CHECK(NSEqualPoints(window.frame.origin, NSMakePoint(start.x + 30, start.y + 20)));
        const NSEventModifierFlags each[] = {NSEventModifierFlagCommand, NSEventModifierFlagOption, NSEventModifierFlagControl};
        for (int i = 0; i < 3; i++) {
            [stage mouseDown:mouse(NSEventTypeLeftMouseDown, 10, 10, each[i])];
            pointer = NSMakePoint(40 + i, 50);
            [stage mouseDragged:mouse(NSEventTypeLeftMouseDragged, 0, 0, 0)];
            CHECK(window.frame.origin.x == 30 + i && window.frame.origin.y == 40 && !pending_count);
        }
        // Without its release, a drag still ends at the next plain press, which is the game's.
        NSPoint resting = window.frame.origin;
        [stage mouseDown:mouse(NSEventTypeLeftMouseDown, 200, 200, 0)];
        pointer = NSMakePoint(700, 700);
        [stage mouseDragged:mouse(NSEventTypeLeftMouseDragged, 0, 0, 0)];
        [stage mouseUp:mouse(NSEventTypeLeftMouseUp, 0, 0, 0)];
        CHECK(NSEqualPoints(window.frame.origin, resting));
        CHECK(pending_count == 2 && take() == RP_MOUSE_DOWN && take() == RP_MOUSE_UP);

        // Sizes. The rest depends on this Mac having a display.
        if (NSScreen.screens.count) {
            resizes = 0;
            for (int i = 0; i < 20; i++) command(@"-");
            CHECK(NSEqualSizes(window.frame.size, NSMakeSize(320, 180)) && resizes > 0);
            CHECK(pending_count && NSEqualSizes(stage.frame.size, window.frame.size));
            for (int i = 0; i < 40; i++) command(i % 2 ? @"+" : @"=");
            NSRect area = (window.screen ?: NSScreen.screens.firstObject).visibleFrame, f = window.frame;
            CHECK(NSContainsRect(area, f) && f.size.width > 320);
            CHECK(f.size.width + STEP_W > area.size.width || f.size.height + STEP_H > area.size.height);
            [window setFrameOrigin:NSMakePoint(NSMinX(area) - 90000, NSMinY(area) - 90000)];
            sync_display();
            bool inside = false;
            for (NSScreen *screen in NSScreen.screens) inside |= NSContainsRect(screen.visibleFrame, window.frame);
            CHECK(inside);
        } else puts("SKIP sizes: no display");
        window_close();
        CHECK(closes == 2 && !pending_count);
        puts("light window passed");
    }
}
