// Feeds AppKit events straight to the Mac player's view, without a window or an application, and prints
// what its ticks received. Run by keys.mjs and keys_tests.blood, which list the events.
#define main player_main
#include "../../platform/native/macos/pixels.m"
#undef main
#import <objc/runtime.h>

static unsigned saves, closes, minimizes, drags;

// Counts what the player asks of its window.
@interface FakeWindow : NSObject
@property NSRect frame;
@property BOOL hasShadow;
@end
@implementation FakeWindow
- (BOOL)isMiniaturized { return NO; }
- (BOOL)isKeyWindow { return NO; }
- (CGFloat)backingScaleFactor { return 2; }
- (NSScreen *)screen { return nil; }
- (void)setFrame:(NSRect)frame display:(BOOL)display { (void)display; self.frame = frame; }
- (void)close { closes++; }
- (void)miniaturize:(id)sender { (void)sender; minimizes++; }
- (void)performWindowDragWithEvent:(NSEvent *)event { (void)event; drags++; }
@end

// No dialog may open. Saving counts, and a failure ends the test.
static void replace_dialogs(void) {
    method_setImplementation(class_getClassMethod(NSSavePanel.class, @selector(savePanel)),
        imp_implementationWithBlock(^NSSavePanel *(id panel) { (void)panel; saves++; return nil; }));
    method_setImplementation(class_getInstanceMethod(NSAlert.class, @selector(runModal)),
        imp_implementationWithBlock(^NSModalResponse(NSAlert *alert) {
            fprintf(stderr, "%s\n", alert.informativeText.UTF8String);
            exit(1);
        }));
}

static unsigned long flags_held; // what the next key or click carries

static void key(unsigned short code, char action) {
    NSEvent *event = [NSEvent keyEventWithType:action == '-' ? NSEventTypeKeyUp : NSEventTypeKeyDown
        location:NSZeroPoint modifierFlags:flags_held timestamp:0 windowNumber:0 context:nil characters:@""
        charactersIgnoringModifiers:@"" isARepeat:action == '*' keyCode:code];
    if (action == '-') [stage keyUp:event];
    else [stage keyDown:event];
}

// Shift has no key events, only flags.
static void flags_changed(unsigned short code, unsigned long all) {
    flags_held = all;
    [stage flagsChanged:[NSEvent keyEventWithType:NSEventTypeFlagsChanged location:NSZeroPoint modifierFlags:all timestamp:0
        windowNumber:0 context:nil characters:@"" charactersIgnoringModifiers:@"" isARepeat:NO keyCode:code]];
}

static void mouse(NSEventType type, int x, int y) {
    NSEvent *event = [NSEvent mouseEventWithType:type location:NSMakePoint(x + 0.5, HEIGHT - y - 0.5) modifierFlags:flags_held
        timestamp:0 windowNumber:0 context:nil eventNumber:0 clickCount:1 pressure:1];
    if (type == NSEventTypeLeftMouseDown) [stage mouseDown:event];
    else if (type == NSEventTypeLeftMouseUp) [stage mouseUp:event];
    else [stage mouseMoved:event];
}

#if TAPE_QUEUE
// A game that asks for something stops when nobody listens.
static void nobody(void *state, const uint32_t *words, uint32_t count) { (void)state, (void)words, (void)count; }
#endif

int main(int argc, char **argv) {
    @autoreleasepool {
        replace_dialogs();
#if TAPE_QUEUE
        rend_on_send(NULL, nobody);
#endif
        window = (PixelWindow *)(id)[FakeWindow new];
        host = [Host new];
        picture = [CALayer layer];
        buttons = [CALayer layer];
        buttons.opacity = 0;
        stage = [[Stage alloc] initWithFrame:NSMakeRect(0, 0, WIDTH, HEIGHT)];
        [stage fit];
        demo = atoi(argv[1]);
        reset_game();
#ifdef REND_SAVER
        [NSApplication sharedApplication];
        open_menus();
#endif
        unsigned toggles = 0;
        printf("{\"ticks\":[");
        for (int i = 2, ticks = 0; i < argc; i++) {
            const bool before = fullscreen;
            int a = 0, b = 0;
            unsigned long all = 0;
            char action = 0;
            if (!strcmp(argv[i], ".")) {
                const uint32_t x = pointer_x, y = pointer_y;
                tick();
                show_buttons(); // As every refresh does.
                printf("%s[%u,%u,%u]", ticks++ ? "," : "", out[KEYS], x, y);
            } else if (sscanf(argv[i], "@%d,%d", &a, &b) == 2) mouse(NSEventTypeMouseMoved, a, b);
            else if (sscanf(argv[i], "!%d,%d", &a, &b) == 2) mouse(NSEventTypeLeftMouseDown, a, b);
            else if (sscanf(argv[i], "^%d,%d", &a, &b) == 2) mouse(NSEventTypeLeftMouseUp, a, b);
            else if (!strcmp(argv[i], "~")) [host windowDidResignKey:[NSNotification notificationWithName:@"" object:nil]];
            else if (!strcmp(argv[i], "&")) fought -= 1;
#ifdef REND_SAVER
            else if (!strcmp(argv[i], "%")) { // The menu, which has to have an item for it.
                NSMenuItem *save = [[NSApp.mainMenu itemWithTitle:@"File"].submenu itemWithTitle:@"Save Replay…"];
                if (![save.keyEquivalent isEqualToString:@"s"] || save.action != @selector(saveReplay:)) return 2;
                ((void (*)(id, SEL, id))[PixelWindow instanceMethodForSelector:save.action])(window, save.action, save);
            }
#endif
            else if (sscanf(argv[i], "%d=%lx", &a, &all) == 2) flags_changed((unsigned short)a, all);
            else if (sscanf(argv[i], "%d%c", &a, &action) == 2) key((unsigned short)a, action);
            else return 2;
            toggles += fullscreen != before;
        }
        show_buttons();
        const CGImageRef drawn = (__bridge CGImageRef)buttons.contents;
        if (buttons.opacity > 0 && CGImageGetWidth(drawn) != 2 * BUTTONS_WIDTH) return 2;
        printf("],\"toggles\":%u,\"saves\":%u,\"window\":[%u,%u,%u,%u,%u]}\n", toggles, saves, closes, minimizes, drags,
            under_pointer(), buttons.opacity > 0);
    }
    return 0;
}
