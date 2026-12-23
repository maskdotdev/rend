// The macOS window, its GL context and what the system reports about them. Main thread only.
#include "window.h"
#include "../bridge.h"
#include "../../desktop/stage.h"
#import <Carbon/Carbon.h> // Key codes and the quit event. Nothing here links Carbon.
#import <Cocoa/Cocoa.h>
#import <QuartzCore/CADisplayLink.h>
#include <stdio.h>
#include <time.h>

@interface Stage : NSView
@end

@interface Host : NSObject <NSApplicationDelegate, NSWindowDelegate>
@end

static Host *host; // AppKit's delegate references are weak.
static NSWindow *window;
static Stage *stage;
static NSOpenGLContext *context;
static CADisplayLink *display_link API_AVAILABLE(macos(14.0));
static NSRunLoopMode const present_mode = @"RendPresent";
static bool ready;

static uint32_t pending[RP_DISPLAY]; // Oldest first, each fact at most once, so it cannot overflow.
static size_t pending_count;
static bool dispatching;  // Inside sendEvent:, which AppKit holds while it tracks a menu or a resize.
static bool out_of_sight; // As last told.
static void sync_display(void);

// Facts

// Repeating a fact moves it to the end, so the last of any opposing pair still wins.
static void tell(uint32_t fact) {
    bool wake = !dispatching && !pending_count;
    size_t kept = 0;
    for (size_t i = 0; i < pending_count; i++)
        if (pending[i] != fact) pending[kept++] = pending[i];
    pending[kept++] = fact;
    pending_count = kept;
    if (!wake) return;
    // Notifications can arrive while nextEventMatchingMask: sleeps. Only an event ends that.
    [NSApp postEvent:[NSEvent otherEventWithType:NSEventTypeApplicationDefined location:NSZeroPoint modifierFlags:0
                                       timestamp:0 windowNumber:0 context:nil subtype:0 data1:0 data2:0]
             atStart:NO];
}

static uint32_t take(void) {
    uint32_t fact = pending[0];
    pending_count--;
    memmove(pending, pending + 1, pending_count * sizeof *pending);
    return fact;
}

static void update_sight(void) {
    bool hidden = NSApp.hidden || window.miniaturized || !(window.occlusionState & NSWindowOcclusionStateVisible);
    if (hidden == out_of_sight) return;
    out_of_sight = hidden;
    if (@available(macOS 14.0, *)) display_link.paused = hidden;
    tell(hidden ? RP_HIDE : RP_SHOW);
}

static void resized(void) {
    [context update]; // The surface does not follow its view otherwise.
    tell(RP_DAMAGE);
    // Blood cannot run until AppKit lets go of a resize, so the last frame has to fill in.
    if (dispatching && stage.inLiveResize && !out_of_sight) rp_show();
}

// Read before AppKit sees them. It keeps the release of a key from the window while Command is down.
static void on_key(NSEvent *event) {
    bool down = event.type == NSEventTypeKeyDown;
    NSEventModifierFlags shortcut = NSEventModifierFlagCommand | NSEventModifierFlagControl | NSEventModifierFlagOption;
    if (down && (event.ARepeat || (event.modifierFlags & shortcut) || event.window != window)) return;
    switch (event.keyCode) {
    case kVK_Space: tell(down ? RP_SPACE_DOWN : RP_SPACE_UP); break;
    case kVK_UpArrow: tell(down ? RP_UP_DOWN : RP_UP_UP); break;
    default:
        // R is a letter, so follow the current layout (including Dvorak).
        if (down && [event.charactersIgnoringModifiers.lowercaseString isEqualToString:@"r"]) tell(RP_RESTART);
        break;
    }
}

static void dispatch(NSEvent *event) {
    dispatching = true;
    if (event.type == NSEventTypeKeyDown || event.type == NSEventTypeKeyUp) on_key(event);
    [NSApp sendEvent:event];
    dispatching = false;
}

@implementation Stage
- (BOOL)isOpaque { return YES; }
- (BOOL)acceptsFirstResponder { return YES; }
- (BOOL)wantsUpdateLayer { return YES; } // GL draws here, so AppKit needs no bitmap of its own.
- (void)updateLayer { tell(RP_DAMAGE); }
- (void)keyDown:(NSEvent *)event { (void)event; } // An unhandled key beeps.
// The title bar and resize edges take their own clicks, and so does the click that activates the window.
// The view that got the press also gets its release, wherever that is.
- (void)mouseDown:(NSEvent *)event {
    int width, height;
    if (!window_size(&width, &height)) return;
    StageRect area = stage_viewport((StagePoint){STAGE_W, STAGE_H}, width, height);
    NSPoint p = [self convertPointToBacking:[self convertPoint:event.locationInWindow fromView:nil]];
    // AppKit starts at the bottom left. Presses in the black bars do nothing.
    CGFloat x = p.x - area.x, y = height - p.y - area.y;
    if (x >= 0 && x < area.w && y >= 0 && y < area.h) tell(RP_MOUSE_DOWN);
}
- (void)mouseUp:(NSEvent *)event { (void)event; tell(RP_MOUSE_UP); }
@end

@implementation Host
- (void)refresh:(id)sender { (void)sender; ready = true; }
// Blood saves and then returns from rp_run(), so AppKit must never exit the process itself.
- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)app {
    (void)app;
    tell(RP_QUIT);
    return NSTerminateCancel;
}
// The Dock and logout ask this way. AppKit's own handler would report the cancel above and stop a logout.
- (void)quit:(NSAppleEventDescriptor *)event reply:(NSAppleEventDescriptor *)reply {
    (void)event, (void)reply;
    tell(RP_QUIT);
}
- (BOOL)windowShouldClose:(NSWindow *)sender {
    (void)sender;
    tell(RP_QUIT);
    return NO;
}

- (void)applicationDidHide:(NSNotification *)note { (void)note; update_sight(); }
- (void)applicationDidUnhide:(NSNotification *)note { (void)note; update_sight(); }
- (void)windowDidMiniaturize:(NSNotification *)note { (void)note; update_sight(); }
- (void)windowDidDeminiaturize:(NSNotification *)note { (void)note; update_sight(); }
- (void)windowDidChangeOcclusionState:(NSNotification *)note { (void)note; update_sight(); }

- (void)windowDidResignKey:(NSNotification *)note { (void)note; tell(RP_BLUR); }
- (void)menuOpened:(NSNotification *)note { (void)note; tell(RP_BLUR); } // An open menu swallows releases.

- (void)windowDidResize:(NSNotification *)note { (void)note; resized(); }
- (void)windowDidChangeBackingProperties:(NSNotification *)note { (void)note; resized(); }
- (void)windowDidChangeScreen:(NSNotification *)note { (void)note; sync_display(); resized(); tell(RP_DISPLAY); }
- (void)applicationDidChangeScreenParameters:(NSNotification *)note { (void)note; sync_display(); resized(); tell(RP_DISPLAY); }
@end

// Bridge

uint64_t rp_now(void) { return clock_gettime_nsec_np(CLOCK_UPTIME_RAW); }

uint32_t rp_event(uint64_t wait_ns) {
    uint64_t now = rp_now(), deadline = wait_ns > UINT64_MAX - now ? UINT64_MAX : now + wait_ns;
    for (;;) @autoreleasepool {
        if (pending_count) return take();
        now = rp_now();
        NSDate *until = now < deadline ? [NSDate dateWithTimeIntervalSinceNow:(double)(deadline - now) / NSEC_PER_SEC]
                                       : NSDate.distantPast;
        NSEvent *event = [NSApp nextEventMatchingMask:NSEventMaskAny untilDate:until inMode:NSDefaultRunLoopMode dequeue:YES];
        if (event) dispatch(event);
        else if (!pending_count && rp_now() >= deadline) return RP_NONE; // Dates follow the wall clock, which can jump.
    }
}

uint32_t rp_refresh(void) {
    @autoreleasepool {
        NSScreen *screen = window.screen;
        if (!screen) return 0;
        CGDisplayModeRef mode = CGDisplayCopyDisplayMode([screen.deviceDescription[@"NSScreenNumber"] unsignedIntValue]);
        double rate = mode ? CGDisplayModeGetRefreshRate(mode) : 0;
        CGDisplayModeRelease(mode);
        if (rate <= 0) rate = screen.maximumFramesPerSecond; // Some built-in displays leave their mode's rate out.
        return (uint32_t)(rate * 1000 + 0.5);
    }
}

// Window

// On ProMotion, waiting in flushBuffer can alternate short and long frames. Let the view tell
// us when to swap. Blood still chooses when to draw. Standard displays keep the GL interval.
static void sync_display(void) {
    GLint interval = 1;
    if (@available(macOS 14.0, *)) {
        [display_link invalidate];
        display_link = nil;
        NSInteger rate = window.screen.maximumFramesPerSecond;
        if (rate >= 120) {
            display_link = [stage displayLinkWithTarget:host selector:@selector(refresh:)];
            display_link.preferredFrameRateRange = CAFrameRateRangeMake(60, 120, 120);
            display_link.paused = out_of_sight;
            [display_link addToRunLoop:NSRunLoop.mainRunLoop forMode:present_mode];
            if (display_link) interval = 0;
        }
    }
    [context setValues:&interval forParameter:NSOpenGLContextParameterSwapInterval];
}

static NSMenu *add_menu(NSMenu *bar, NSString *title) {
    NSMenuItem *item = [bar addItemWithTitle:title action:nil keyEquivalent:@""];
    item.submenu = [[NSMenu alloc] initWithTitle:title];
    return item.submenu;
}

static void open_app(NSString *title) {
    [NSApplication sharedApplication];
    host = [Host new];
    NSApp.delegate = host;
    [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular]; // For a player outside an app bundle.
    NSWindow.allowsAutomaticWindowTabbing = NO; // Also keeps tab commands out of the menus.

    NSMenu *bar = [NSMenu new], *app = add_menu(bar, title), *view = add_menu(bar, @"Window");
    [app addItemWithTitle:[@"Hide " stringByAppendingString:title] action:@selector(hide:) keyEquivalent:@"h"];
    [app addItemWithTitle:@"Hide Others" action:@selector(hideOtherApplications:) keyEquivalent:@"h"]
        .keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagOption;
    [app addItemWithTitle:@"Show All" action:@selector(unhideAllApplications:) keyEquivalent:@""];
    [app addItem:NSMenuItem.separatorItem];
    [app addItemWithTitle:[@"Quit " stringByAppendingString:title] action:@selector(terminate:) keyEquivalent:@"q"];
    [view addItemWithTitle:@"Close" action:@selector(performClose:) keyEquivalent:@"w"];
    [view addItemWithTitle:@"Minimize" action:@selector(performMiniaturize:) keyEquivalent:@"m"];
    [view addItemWithTitle:@"Zoom" action:@selector(performZoom:) keyEquivalent:@""];
    [view addItemWithTitle:@"Enter Full Screen" action:@selector(toggleFullScreen:) keyEquivalent:@"f"]
        .keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagControl;
    NSApp.mainMenu = bar;
    NSApp.windowsMenu = view;
    [NSNotificationCenter.defaultCenter addObserver:host selector:@selector(menuOpened:)
                                               name:NSMenuDidBeginTrackingNotification object:bar];

    [NSApp finishLaunching]; // Blood's loop stands in for [NSApp run], which would do this.
    [NSAppleEventManager.sharedAppleEventManager setEventHandler:host andSelector:@selector(quit:reply:)
                                                   forEventClass:kCoreEventClass andEventID:kAEQuitApplication];
}

static bool open_context(void) {
    const NSOpenGLPixelFormatAttribute wanted[] = {
        NSOpenGLPFAOpenGLProfile, NSOpenGLProfileVersion4_1Core, NSOpenGLPFADoubleBuffer, NSOpenGLPFAColorSize, 24,
        NSOpenGLPFADepthSize, 0, NSOpenGLPFAAllowOfflineRenderers, // Lets a laptop stay on its integrated GPU.
        0,
    };
    NSOpenGLPixelFormat *format = [[NSOpenGLPixelFormat alloc] initWithAttributes:wanted];
    if (format) context = [[NSOpenGLContext alloc] initWithFormat:format shareContext:nil];
    return context;
}

static void open_stage(NSString *title) {
    NSSize size = {STAGE_W, STAGE_H}, area = NSScreen.screens.firstObject.visibleFrame.size;
    if (area.width >= 1152 && area.height >= 648 + 40) size = NSMakeSize(1152, 648); // Leaves room for the title bar.
    NSRect frame = {NSZeroPoint, size};
    window = [[NSWindow alloc] initWithContentRect:frame
                                         styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                                                   NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable
                                           backing:NSBackingStoreBuffered defer:NO];
    window.releasedWhenClosed = NO; // ARC owns it.
    window.restorable = NO;
    window.title = title;
    window.contentMinSize = NSMakeSize(STAGE_W / 2, STAGE_H / 2);
    window.backgroundColor = NSColor.blackColor; // Until the first frame.
    window.colorSpace = NSColorSpace.sRGBColorSpace; // A wide display would oversaturate the game's colors.

    stage = [[Stage alloc] initWithFrame:frame];
    window.contentView = stage;
    [window makeFirstResponder:stage];
    [window center];

#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations" // GL_SILENCE_DEPRECATION misses these two.
    stage.wantsBestResolutionOpenGLSurface = YES;
    context.view = stage;
#pragma clang diagnostic pop
    [context makeCurrentContext];
    sync_display();

    window.delegate = host;
    [window makeKeyAndOrderFront:nil];
    // Launched hidden, it stays so, and no notification would say it.
    if (NSApp.hidden) update_sight();
    else [NSApp activateIgnoringOtherApps:YES]; // A player started from a terminal opens behind it otherwise.
}

int window_open(const char *title, char *err) {
    @autoreleasepool {
        open_app(@(title));
        if (!open_context()) {
            snprintf(err, REND_ERROR, "window: this Mac has no OpenGL 4.1 renderer");
            return 0;
        }
        open_stage(@(title));
        return 1;
    }
}

void window_close(void) {
    @autoreleasepool {
        if (@available(macOS 14.0, *)) {
            [display_link invalidate];
            display_link = nil;
        }
        window.delegate = nil;
        [NSOpenGLContext clearCurrentContext];
        [context clearDrawable];
        [window close];
        context = nil;
        stage = nil;
        window = nil;
        pending_count = 0;
        out_of_sight = false;
    }
}

int window_size(int *width, int *height) {
    NSSize size = [stage convertRectToBacking:stage.bounds].size;
    *width = (int)size.width;
    *height = (int)size.height;
    return *width > 0 && *height > 0;
}

int window_swap(void) {
    @autoreleasepool {
        if (@available(macOS 14.0, *)) {
            if (display_link && !out_of_sight && !dispatching) {
                // Keep input and resizing out of a swap. A missing display pulse must not hang quit.
                NSDate *until = [NSDate dateWithTimeIntervalSinceNow:0.035];
                ready = false;
                while (!ready && until.timeIntervalSinceNow > 0) {
                    if (![NSRunLoop.mainRunLoop runMode:present_mode beforeDate:until]) break;
                }
            }
        }
        [context flushBuffer];
        return context != nil;
    }
}

void window_title(const char *title) {
    @autoreleasepool { window.title = @(title); }
}
