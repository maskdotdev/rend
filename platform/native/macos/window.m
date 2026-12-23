// The macOS window, its GL context and what the system reports about them. Main thread only.
// REND_LIGHT draws with light.m instead, in a borderless window with whole-pixel zoom steps.
#include "window.h"
#include "../bridge.h"
#include "../../desktop/stage.h"
#import <Carbon/Carbon.h> // Key codes and the quit event. Nothing here links Carbon.
#import <Cocoa/Cocoa.h>
#ifdef REND_LIGHT
#include "light.h"
#include "../../raster/raster.h"
#else
#import <QuartzCore/CADisplayLink.h>
#endif
#include <stdio.h>
#include <time.h>

@interface Stage : NSView
@end

@interface Host : NSObject <NSApplicationDelegate, NSWindowDelegate>
@end

static Host *host; // AppKit's delegate references are weak.
static NSWindow *window;
static Stage *stage;
#ifdef REND_LIGHT
static NSPoint grip; // Where a drag holds the window, from its bottom left.
static bool dragging;
#else
static NSOpenGLContext *context;
static CADisplayLink *display_link API_AVAILABLE(macos(14.0));
static NSRunLoopMode const present_mode = @"RendPresent";
static bool ready;
#endif

static uint32_t pending[RP_DISPLAY]; // Oldest first, each fact at most once, so it cannot overflow.
static size_t pending_count;
static bool dispatching;  // Inside sendEvent:, which AppKit holds while it tracks a menu or a resize.
static bool out_of_sight; // As last told.
static const NSEventModifierFlags shortcut_keys =
    NSEventModifierFlagCommand | NSEventModifierFlagControl | NSEventModifierFlagOption;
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
#ifndef REND_LIGHT
    if (@available(macOS 14.0, *)) display_link.paused = hidden;
#endif
    tell(hidden ? RP_HIDE : RP_SHOW);
}

static void resized(void) {
    // The surface does not follow its view otherwise.
#ifdef REND_LIGHT
    light_resize();
#else
    [context update];
#endif
    tell(RP_DAMAGE);
    // Blood cannot run until AppKit lets go of a resize, so the last frame has to fill in.
    if (dispatching && stage.inLiveResize && !out_of_sight) rp_show();
}

#ifdef REND_LIGHT
// Every texel covers a whole number of points, on both standard and Retina displays.
enum { STEP_W = RP_RASTER_WIDTH, STEP_H = RP_RASTER_HEIGHT, FIRST_STEPS = 3, LEAST_STEPS = 1 };

// The nearest frame to the one asked for that is all inside the area, if any fits.
static NSRect fit_frame(CGFloat steps, NSPoint center, NSRect area) {
    steps = MAX(LEAST_STEPS, floor(MIN(steps, MIN(area.size.width / STEP_W, area.size.height / STEP_H))));
    CGFloat w = steps * STEP_W, h = steps * STEP_H;
    return NSMakeRect(MAX(NSMinX(area), MIN(floor(center.x - w / 2), NSMaxX(area) - w)),
                      MAX(NSMinY(area), MIN(floor(center.y - h / 2), NSMaxY(area) - h)), w, h);
}

static void change_size(int steps) {
    NSScreen *screen = window.screen ?: NSScreen.screens.firstObject; // Its own display may be gone.
    if (!screen) return;
    NSRect old = window.frame, frame = fit_frame(old.size.width / STEP_W + steps,
                                                 NSMakePoint(NSMidX(old), NSMidY(old)), screen.visibleFrame);
    dragging = false; // The grip may no longer be inside.
    if (!NSEqualRects(frame, old)) [window setFrame:frame display:NO];
}

// Brings the window back into view after a display changes. During a drag it is already under the pointer.
static void sync_display(void) {
    if (!dragging) change_size(0);
}

static void grab(NSEvent *event) {
    grip = event.locationInWindow;
    dragging = true;
}

static void drag(void) {
    NSPoint mouse = NSEvent.mouseLocation;
    if (dragging) [window setFrameOrigin:NSMakePoint(mouse.x - grip.x, mouse.y - grip.y)];
}

static void on_shortcut(NSEvent *event) {
    NSEventModifierFlags held = event.modifierFlags & shortcut_keys;
    if (!held && event.keyCode == kVK_Escape) tell(RP_QUIT);
    if (held != NSEventModifierFlagCommand) return;
    NSString *key = event.characters; // As in a menu. Some layouts change while Command is down.
    switch (key.length ? [key characterAtIndex:0] : 0) {
    case 'Q': case 'q':
    case 'W': case 'w': tell(RP_QUIT); break;
    case 'H': case 'h': [NSApp hide:nil]; break;
    case '=': // The same key without Shift.
    case '+': change_size(1); break;
    case '-': change_size(-1); break;
    }
}
#endif

// Read before AppKit sees them. It keeps the release of a key from the window while Command is down.
static void on_key(NSEvent *event) {
    bool down = event.type == NSEventTypeKeyDown;
    if (down && (event.ARepeat || event.window != window)) return;
#ifdef REND_LIGHT
    if (down) on_shortcut(event);
#endif
    if (down && (event.modifierFlags & shortcut_keys)) return;
    switch (event.keyCode) {
    case kVK_Space: tell(down ? RP_SPACE_DOWN : RP_SPACE_UP); break;
    case kVK_UpArrow: tell(down ? RP_UP_DOWN : RP_UP_UP); break;
    default:
        // R is a letter, so follow the current layout (including Dvorak).
        if (down) {
            NSString *key = event.charactersIgnoringModifiers;
            if ([key isEqualToString:@"r"] || [key isEqualToString:@"R"]) tell(RP_RESTART);
        }
        break;
    }
}

static void dispatch(NSEvent *event) {
    dispatching = true;
    bool key = event.type == NSEventTypeKeyDown || event.type == NSEventTypeKeyUp;
    if (key) on_key(event);
#ifdef REND_LIGHT
    // This window has no text fields. AppKit handles the menus by mouse and on_shortcut handles their keys.
    if (!key) [NSApp sendEvent:event];
#else
    [NSApp sendEvent:event];
#endif
    dispatching = false;
}

@implementation Stage
- (BOOL)isOpaque { return YES; }
- (BOOL)acceptsFirstResponder { return YES; }
- (BOOL)wantsUpdateLayer { return YES; } // The game draws here, so AppKit needs no bitmap of its own.
- (void)updateLayer { tell(RP_DAMAGE); }
- (void)keyDown:(NSEvent *)event { (void)event; } // An unhandled key beeps.
// The title bar and resize edges take their own clicks, and so does the click that activates the window.
// The view that got the press also gets its release, wherever that is.
- (void)mouseDown:(NSEvent *)event {
#ifdef REND_LIGHT
    dragging = false; // The last release can get lost.
    if (event.modifierFlags & shortcut_keys) {
        grab(event);
        return;
    }
#endif
    int width, height;
    if (!window_size(&width, &height)) return;
    StageRect area = stage_viewport((StagePoint){STAGE_W, STAGE_H}, width, height);
    NSPoint p = [self convertPointToBacking:[self convertPoint:event.locationInWindow fromView:nil]];
    // AppKit starts at the bottom left. Presses in the black bars do nothing.
    CGFloat x = p.x - area.x, y = height - p.y - area.y;
    if (x >= 0 && x < area.w && y >= 0 && y < area.h) tell(RP_MOUSE_DOWN);
}
#ifdef REND_LIGHT
// Blood ignores the release that ends a drag, because no press came before it.
- (void)mouseUp:(NSEvent *)event { (void)event; dragging = false; tell(RP_MOUSE_UP); }
- (void)mouseDragged:(NSEvent *)event { (void)event; drag(); }
- (void)rightMouseDown:(NSEvent *)event { grab(event); }
- (void)rightMouseDragged:(NSEvent *)event { (void)event; drag(); }
- (void)rightMouseUp:(NSEvent *)event { (void)event; dragging = false; }
#else
- (void)mouseUp:(NSEvent *)event { (void)event; tell(RP_MOUSE_UP); }
#endif
@end

@implementation Host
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

- (void)windowDidResize:(NSNotification *)note { (void)note; resized(); }
- (void)windowDidChangeBackingProperties:(NSNotification *)note { (void)note; resized(); }
- (void)windowDidChangeScreen:(NSNotification *)note { (void)note; sync_display(); resized(); tell(RP_DISPLAY); }
- (void)applicationDidChangeScreenParameters:(NSNotification *)note { (void)note; sync_display(); resized(); tell(RP_DISPLAY); }

- (void)menuOpened:(NSNotification *)note { (void)note; tell(RP_BLUR); } // An open menu swallows releases.
#ifdef REND_LIGHT
- (void)larger:(id)sender { (void)sender; change_size(1); }
- (void)smaller:(id)sender { (void)sender; change_size(-1); }
- (void)centerWindow:(id)sender { (void)sender; [window center]; }
#else
- (void)refresh:(id)sender { (void)sender; ready = true; }
#endif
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

#ifdef REND_LIGHT
@interface BareWindow : NSWindow
@end

@implementation BareWindow // AppKit keeps the keyboard from a window without a title bar.
- (BOOL)canBecomeKeyWindow { return YES; }
- (BOOL)canBecomeMainWindow { return YES; }
@end

static NSWindow *make_window(NSRect area) {
    NSWindow *made = [[BareWindow alloc] initWithContentRect:fit_frame(FIRST_STEPS, NSZeroPoint, area)
                                                   styleMask:NSWindowStyleMaskBorderless
                                                     backing:NSBackingStoreBuffered defer:NO];
    made.animationBehavior = NSWindowAnimationBehaviorNone; // An animation needs a copy of the window.
    return made;
}
#else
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

static void bind_context(void) {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations" // GL_SILENCE_DEPRECATION misses these two.
    stage.wantsBestResolutionOpenGLSurface = YES;
    context.view = stage;
#pragma clang diagnostic pop
    [context makeCurrentContext];
    sync_display();
}

static NSWindow *make_window(NSRect area) {
    NSRect frame = {NSZeroPoint, {STAGE_W, STAGE_H}};
    if (area.size.width >= 1152 && area.size.height >= 648 + 40) frame.size = NSMakeSize(1152, 648); // Leaves room for the title bar.
    NSWindow *made = [[NSWindow alloc] initWithContentRect:frame
                                                 styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                                                           NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable
                                                   backing:NSBackingStoreBuffered defer:NO];
    made.contentMinSize = NSMakeSize(STAGE_W / 2, STAGE_H / 2);
    return made;
}

#endif

static NSMenu *add_menu(NSMenu *bar, NSString *title) {
    NSMenuItem *item = [bar addItemWithTitle:title action:nil keyEquivalent:@""];
    item.submenu = [[NSMenu alloc] initWithTitle:title];
    return item.submenu;
}

static void open_menus(NSString *title) {
    NSWindow.allowsAutomaticWindowTabbing = NO; // Also keeps tab commands out of the menus.

    NSMenu *bar = [NSMenu new], *app = add_menu(bar, title), *view = add_menu(bar, @"Window");
    [app addItemWithTitle:[@"Hide " stringByAppendingString:title] action:@selector(hide:) keyEquivalent:@"h"];
#ifndef REND_LIGHT
    [app addItemWithTitle:@"Hide Others" action:@selector(hideOtherApplications:) keyEquivalent:@"h"]
        .keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagOption;
    [app addItemWithTitle:@"Show All" action:@selector(unhideAllApplications:) keyEquivalent:@""];
#endif
    [app addItem:NSMenuItem.separatorItem];
    [app addItemWithTitle:[@"Quit " stringByAppendingString:title] action:@selector(terminate:) keyEquivalent:@"q"];
#ifdef REND_LIGHT
    [view addItemWithTitle:@"Larger" action:@selector(larger:) keyEquivalent:@"="].target = host;
    [view addItemWithTitle:@"Smaller" action:@selector(smaller:) keyEquivalent:@"-"].target = host;
    [view addItemWithTitle:@"Center" action:@selector(centerWindow:) keyEquivalent:@""].target = host;
    [view addItem:NSMenuItem.separatorItem];
    [view addItemWithTitle:@"Close" action:@selector(terminate:) keyEquivalent:@"w"];
#else
    [view addItemWithTitle:@"Close" action:@selector(performClose:) keyEquivalent:@"w"];
    [view addItemWithTitle:@"Minimize" action:@selector(performMiniaturize:) keyEquivalent:@"m"];
    [view addItemWithTitle:@"Zoom" action:@selector(performZoom:) keyEquivalent:@""];
    [view addItemWithTitle:@"Enter Full Screen" action:@selector(toggleFullScreen:) keyEquivalent:@"f"]
        .keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagControl;
#endif
    NSApp.mainMenu = bar;
#ifndef REND_LIGHT
    NSApp.windowsMenu = view;
#endif
    [NSNotificationCenter.defaultCenter addObserver:host selector:@selector(menuOpened:)
                                               name:NSMenuDidBeginTrackingNotification object:bar];
}

static void open_app(void) {
    [NSApplication sharedApplication];
    host = [Host new];
    NSApp.delegate = host;
    [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular]; // For a player outside an app bundle.
}

static void finish_launching(void) {
    [NSApp finishLaunching]; // Blood's loop stands in for [NSApp run], which would do this.
    [NSAppleEventManager.sharedAppleEventManager setEventHandler:host andSelector:@selector(quit:reply:)
                                                   forEventClass:kCoreEventClass andEventID:kAEQuitApplication];
}

static bool open_stage(NSString *title, char *err) {
    window = make_window(NSScreen.screens.firstObject.visibleFrame);
    window.releasedWhenClosed = NO; // ARC owns it.
    window.restorable = NO;
    window.title = title;
    window.backgroundColor = NSColor.blackColor; // Until the first frame.
    window.colorSpace = NSColorSpace.sRGBColorSpace; // A wide display would oversaturate the game's colors.

    stage = [[Stage alloc] initWithFrame:(NSRect){NSZeroPoint, [window contentRectForFrameRect:window.frame].size}];
#ifdef REND_LIGHT
    if (!light_attach(stage, err)) return false;
#else
    (void)err;
#endif
    window.contentView = stage;
    [window makeFirstResponder:stage];
    [window center];
#ifdef REND_LIGHT
    light_resize(); // The view has no display scale until it joins the window.
#else
    bind_context();
#endif

    window.delegate = host;
    [window makeKeyAndOrderFront:nil];
    // Launched hidden, it stays so, and no notification would say it.
    if (NSApp.hidden) update_sight();
    else [NSApp activateIgnoringOtherApps:YES]; // A player started from a terminal opens behind it otherwise.
    return true;
}

int window_open(const char *title, char *err) {
    @autoreleasepool {
        @autoreleasepool { open_app(); }
        @autoreleasepool { open_menus(@(title)); }
        @autoreleasepool { finish_launching(); }
#ifndef REND_LIGHT
        if (!open_context()) {
            snprintf(err, REND_ERROR, "window: this Mac has no OpenGL 4.1 renderer");
            return 0;
        }
#endif
        if (open_stage(@(title), err)) return 1;
        window_close();
        return 0;
    }
}

void window_close(void) {
    @autoreleasepool {
        window.delegate = nil;
#ifdef REND_LIGHT
        light_close();
        dragging = false;
#else
        if (@available(macOS 14.0, *)) {
            [display_link invalidate];
            display_link = nil;
        }
        [NSOpenGLContext clearCurrentContext];
        [context clearDrawable];
        context = nil;
#endif
        [window close];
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

#ifndef REND_LIGHT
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
#endif

void window_title(const char *title) {
    @autoreleasepool { window.title = @(title); }
}
