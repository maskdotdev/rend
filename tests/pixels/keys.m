// Feeds AppKit events straight to the Mac player's view, without a window or an application, and prints
// what its ticks received. Run by keys.mjs, which lists the events.
#define main player_main
#include "../../platform/native/macos/pixels.m"
#undef main
#import <objc/runtime.h>

static unsigned saves;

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

static void key(unsigned short code, char action) {
    NSEvent *event = [NSEvent keyEventWithType:action == '-' ? NSEventTypeKeyUp : NSEventTypeKeyDown
        location:NSZeroPoint modifierFlags:0 timestamp:0 windowNumber:0 context:nil characters:@""
        charactersIgnoringModifiers:@"" isARepeat:action == '*' keyCode:code];
    if (action == '-') [stage keyUp:event];
    else [stage keyDown:event];
}

static void mouse(NSEventType type, int x, int y) {
    NSEvent *event = [NSEvent mouseEventWithType:type location:NSMakePoint(x + 0.5, HEIGHT - y - 0.5) modifierFlags:0
        timestamp:0 windowNumber:0 context:nil eventNumber:0 clickCount:1 pressure:1];
    if (type == NSEventTypeLeftMouseDown) [stage mouseDown:event];
    else if (type == NSEventTypeLeftMouseUp) [stage mouseUp:event];
    else [stage mouseMoved:event];
}

int main(int argc, char **argv) {
    @autoreleasepool {
        replace_dialogs();
        picture = [CALayer layer];
        stage = [[Stage alloc] initWithFrame:NSMakeRect(0, 0, WIDTH, HEIGHT)];
        [stage fit];
        demo = atoi(argv[1]);
        reset_game();
        unsigned toggles = 0;
        printf("{\"ticks\":[");
        for (int i = 2, ticks = 0; i < argc; i++) {
            const bool before = fullscreen;
            int a = 0, b = 0;
            char action = 0;
            if (!strcmp(argv[i], ".")) {
                const uint32_t x = pointer_x, y = pointer_y;
                tick();
                printf("%s[%u,%u,%u]", ticks++ ? "," : "", out[KEYS], x, y);
            } else if (sscanf(argv[i], "@%d,%d", &a, &b) == 2) mouse(NSEventTypeMouseMoved, a, b);
            else if (sscanf(argv[i], "!%d,%d", &a, &b) == 2) mouse(NSEventTypeLeftMouseDown, a, b);
            else if (sscanf(argv[i], "^%d,%d", &a, &b) == 2) mouse(NSEventTypeLeftMouseUp, a, b);
            else if (sscanf(argv[i], "%d%c", &a, &action) == 2) key((unsigned short)a, action);
            else return 2;
            toggles += fullscreen != before;
        }
        printf("],\"toggles\":%u,\"saves\":%u}\n", toggles, saves);
    }
    return 0;
}
