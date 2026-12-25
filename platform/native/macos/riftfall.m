// The native Mac host for Riftfall: display, clock, input and storage. Blood owns the game, its interface
// and every pixel. The compositor scales one fixed picture. Main thread only.
// Define RIFT_QA for the developer build, which adds the hooks in rift_qa.h.
#import <Cocoa/Cocoa.h>
#import <Carbon/Carbon.h> // Virtual key constants only.
#import <IOSurface/IOSurface.h>
#import <QuartzCore/QuartzCore.h>
#import <QuartzCore/CADisplayLink.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <zlib.h>
#include "rift_devices.h"
#include "rift_tape.h"
#include "riftfall.h" // Generated from the Blood exports.

_Static_assert(__BYTE_ORDER__ == __ORDER_LITTLE_ENDIAN__, "the archive and pixels are little endian");

enum {
    WIDTH = 960, HEIGHT = 540, PIXELS = WIDTH * HEIGHT, PITCH = WIDTH * 4,
    STATE_WORDS = 16384, SURFACES = 3, HARDWARE_KEYS = 128,
    ART_MAGIC = 0x31544652, ART_VERSION = 5, ART_HEADER = 48, ART_LIMIT = 6 * 1024 * 1024, // Words, then bytes.
    TICK_RATE = 60, MAX_TICKS = 5, // The most a late refresh catches up on.
    WHOLE = 256, RESULT_HOLD = 3 * TICK_RATE,
    FIRST_RESUBMIT = 4, RESUBMIT_INTERVAL = 16 // Busy refreshes in a row.
};
enum { MODE = 0, TIME = 3, AGE = 4, ROOM = 5, MUTE = 9, HELD = 11, CUES = 12 }; // State words the host reads. It writes none.
enum { HOME = 0, PLAY = 1, DRAFT = 2, LOSS = 4, WIN = 5 };
enum {
    KEY_LEFT = 1 << 0, KEY_RIGHT = 1 << 1, KEY_UP = 1 << 2, KEY_DOWN = 1 << 3,
    KEY_STRIKE = 1 << 4, KEY_EVADE = 1 << 5, KEY_FLARE = 1 << 6, KEY_ENTER = 1 << 7, KEY_BACK = 1 << 8,
    KEY_ONE = 1 << 9, KEY_TWO = 1 << 10, KEY_THREE = 1 << 11,
    KEY_MOUSE = 1 << 12, KEY_QUIET = 1 << 13, KEY_BLUR = 1 << 16, KEY_POINT = 1 << 17
};

@interface RiftWindow : NSWindow
@end

@interface Stage : NSView
- (void)fit;
@end

@interface Host : NSObject <NSApplicationDelegate, NSWindowDelegate>
@end

static NSString *const save_key = @"riftfall.v1";
static Host *host; // AppKit's delegate references are weak.
static RiftWindow *window;
static Stage *stage;
static CALayer *picture; // Covers the viewport. The black layer behind it shows as bars.
static CADisplayLink *display_link;
static IOSurfaceRef surfaces[SURFACES]; // Most recently shown first.
static unsigned surface_count, busy;
static bool saw_second_in_use; // Has the compositor acquired surfaces[1] since its last submission?

static uint32_t run[STATE_WORDS], previous[STATE_WORDS];
static uint32_t *state = run; // Display either the real run or its disposable practice copy.
static uint32_t *journal, journal_words, sent, light;
static uint32_t wall[PIXELS], wall_index = UINT32_MAX;
static uint32_t *art; // Kept until exit, because audio reads it too.
static uint32_t art_words, seed, profile;
static bool persistent = true, demo, fullscreen, closed, dirty, watching, rematch;
static RiftTape recording, replay;
static uint32_t played;

static uint32_t key_held[HARDWARE_KEYS]; // The game input each physical key is holding.
static uint32_t tapped;                  // Edges since the last tick, so a quick tap is never lost.
static uint32_t pointer_x, pointer_y;
static bool mouse_held;

static CFTimeInterval last; // The refresh the game has reached, or 0 while its clock is stopped.
static double backlog;      // Ticks owed.
static uint32_t shown_alpha = WHOLE;

#ifdef RIFT_QA
#include "rift_qa.h"
#else
#define preferences NSUserDefaults.standardUserDefaults
#endif

static _Noreturn void die(NSString *why) {
    closed = true; // An alert runs its own event loop. Keep the game out of it.
    display_link.paused = YES;
    NSLog(@"riftfall: %@", why);
#ifndef RIFT_QA
    NSAlert *alert = [NSAlert new];
    alert.alertStyle = NSAlertStyleCritical;
    alert.messageText = @"The game has to close.";
    alert.informativeText = why;
    [alert runModal];
#endif
    exit(1);
}

static void must(const char *entry, uint32_t status) {
    if (status != 1) die([NSString stringWithFormat:@"%s returned %u", entry, status]);
}

// Screen

static IOSurfaceRef create_surface(void) {
    NSDictionary *layout = @{
        (__bridge NSString *)kIOSurfaceWidth: @(WIDTH),
        (__bridge NSString *)kIOSurfaceHeight: @(HEIGHT),
        (__bridge NSString *)kIOSurfaceBytesPerElement: @4,
        (__bridge NSString *)kIOSurfaceBytesPerRow: @(PITCH),
        (__bridge NSString *)kIOSurfacePixelFormat: @((uint32_t)'BGRA'),
    };
    IOSurfaceRef surface = IOSurfaceCreate((__bridge CFDictionaryRef)layout);
    if (!surface || IOSurfaceGetBytesPerRow(surface) != PITCH) die(@"could not create a surface");
    // A wide display would oversaturate untagged colors.
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CFPropertyListRef tag = space ? CGColorSpaceCopyPropertyList(space) : NULL;
    if (tag) {
        IOSurfaceSetValue(surface, kIOSurfaceColorSpace, tag);
        CFRelease(tag);
    }
    if (space) CGColorSpaceRelease(space);
    return surface;
}

// Surfaces the compositor still holds stay in the pool, so a quick return never costs a fourth.
static void trim_surfaces(void) {
    unsigned kept = MIN(surface_count, 1u);
    for (unsigned i = kept; i < surface_count; i++) {
        if (IOSurfaceIsInUse(surfaces[i])) surfaces[kept++] = surfaces[i];
        else CFRelease(surfaces[i]);
    }
    surface_count = kept;
    saw_second_in_use = kept > 1;
    busy = 0;
}

// Never write the front. A newly queued picture may appear free until the compositor acquires it,
// so the one just behind the front needs an observed release.
static unsigned next_surface(void) {
    if (surface_count >= 2) {
        if (IOSurfaceIsInUse(surfaces[1])) saw_second_in_use = true;
        else if (saw_second_in_use || IOSurfaceIsInUse(surfaces[0])) return 1;
    }
    for (unsigned i = 2; i < surface_count; i++) {
        if (!IOSurfaceIsInUse(surfaces[i])) return i;
    }
    return surface_count;
}

// During a live resize AppKit commits the picture along with the window.
static void commit_picture(void) {
    if (!stage.inLiveResize) [CATransaction flush];
}

// The compositor can hold every surface until it gets the picture again. Setting the same contents may
// not count as a change. Both assignments share a transaction, so the screen never goes blank.
static void resubmit(void) {
    id current = picture.contents;
    picture.contents = nil;
    picture.contents = current;
    commit_picture();
}

static void load_wall(void) {
    const uint32_t index = rf_room(state, STATE_WORDS);
    if (index == wall_index) return;
    must("rf_wall", rf_wall(index, art, art_words, wall, PIXELS));
    wall_index = index;
}

// Returns false while every surface is in use. The last picture stays up, so try again next refresh.
static bool present(uint32_t alpha, CFTimeInterval target) {
    // The wall is private to the game. Decode it while the compositor
    // finishes with the last room's surfaces, before waiting for a free one.
    load_wall();
    bool front_in_use = surface_count && IOSurfaceIsInUse(surfaces[0]);
    unsigned index = next_surface();
    // Give the compositor a bounded chance to return a surface before skipping.
    const CFTimeInterval until = MIN(target + 0.001, CACurrentMediaTime() + 0.0045);
    while (index == SURFACES && !stage.inLiveResize && CACurrentMediaTime() < until) {
        usleep(100);
        index = next_surface();
    }
    if (index == SURFACES) {
        if (++busy % RESUBMIT_INTERVAL == FIRST_RESUBMIT) resubmit();
        return false;
    }
    busy = 0;

    IOSurfaceRef surface = index < surface_count ? surfaces[index] : create_surface();
    if (index == surface_count) surface_count++;
    if (IOSurfaceLock(surface, 0, NULL)) die(@"could not lock a surface");
    uint32_t *pixels = IOSurfaceGetBaseAddress(surface);
    must("rf_screen", rf_screen(state, STATE_WORDS, previous, STATE_WORDS, art, art_words, wall, PIXELS,
                            alpha, journal, journal_words, pixels, PIXELS));
    must("rf_swap", rf_swap(pixels, PIXELS)); // The Mac displays BGRA.
    if (IOSurfaceUnlock(surface, 0, NULL)) die(@"could not unlock a surface");

    // It may have been acquired during the draw or the wait above.
    if (index && !front_in_use) front_in_use = IOSurfaceIsInUse(surfaces[0]);
    memmove(surfaces + 1, surfaces, index * sizeof *surfaces);
    surfaces[0] = surface;
    saw_second_in_use = front_in_use;
    picture.contents = (__bridge id)surface;
    commit_picture();
    shown_alpha = alpha;
    dirty = false;
    return true;
}

// Only play asks for the display's full rate. The simulation always runs at 60 Hz.
// rf_light packs a rewind generation, history length and practice mode.
static bool waiting(void) { return (light & 255) == 2; }

static void set_pace(void) {
    const float most = MAX((window.screen ?: NSScreen.mainScreen).maximumFramesPerSecond, TICK_RATE);
    const float rate = state[MODE] == PLAY && !waiting() ? most : TICK_RATE;
    display_link.preferredFrameRateRange = CAFrameRateRangeMake(rate, rate, rate);
}

// A plain borderless cover. It keeps the window in its own space and leaves Escape to the game.
static void toggle_fullscreen(void) {
    static NSRect windowed;
    NSScreen *screen = window.screen ?: NSScreen.mainScreen;
    if (closed || !screen || window.miniaturized) return;
    fullscreen = !fullscreen;
    if (fullscreen) windowed = window.frame;
    NSApp.presentationOptions = fullscreen
        ? NSApplicationPresentationHideDock | NSApplicationPresentationHideMenuBar
        : NSApplicationPresentationDefault;
    window.hasShadow = !fullscreen;
    [window setFrame:fullscreen ? screen.frame : windowed display:YES];
}

// Game

static void release_inputs(void) {
    memset(key_held, 0, sizeof key_held);
    mouse_held = false;
    tapped &= KEY_BLUR; // A pending pause must still arrive.
}

static void reset_game(void) {
    state = run;
    light = 0;
    sent = 0;
    must("rf_reset", rf_reset(seed, profile, state, STATE_WORDS));
    tape_start(&recording, seed, rf_profile(state, STATE_WORDS));
    if (watching) recording.version = replay.version;
    must("rf_log_reset", rf_log_reset(recording.version, journal, journal_words));
    memcpy(previous, state, sizeof previous);
    release_inputs();
    set_pace();
    dirty = true;
}

static void take_over(bool home) {
    if (watching) tape_clear(&replay);
    demo = watching = false;
    release_inputs();
    if (home) {
        profile = 0;
        reset_game();
    }
}

// Use a system file chooser only on request. The display link may keep
// running during the panel, so snapshot this exact tape before showing it.
static void save_replay(void) {
    size_t n;
    const uint32_t *bytes = tape_bytes(&recording, run, &n);
    if (!bytes) {
        NSAlert *alert = [NSAlert new];
        alert.messageText = @"No replay available";
        alert.informativeText = recording.length >= TAPE_MAX_TICKS
            ? @"This session exceeded the one-hour replay limit. Reopen the game to start another recording."
            : @"Riftfall could not record all of this session.";
        [alert runModal];
        return;
    }
    NSData *snapshot = [NSData dataWithBytes:bytes length:n];
    NSSavePanel *panel = NSSavePanel.savePanel;
    panel.nameFieldStringValue = [NSString stringWithFormat:@"Riftfall-%u-%u.rfr", seed, recording.length];
    panel.title = @"Save a Riftfall replay";
    if ([panel runModal] != NSModalResponseOK) return;
    NSError *error = nil;
    if (![snapshot writeToURL:panel.URL options:NSDataWritingAtomic error:&error]) [NSApp presentError:error];
}

static void lose_focus(void) {
    release_inputs();
    if (!demo && !watching && state[MODE] == PLAY) tapped |= KEY_BLUR;
}

static void save_profile(void) {
    const uint32_t current = rf_profile(run, STATE_WORDS);
    if (!persistent || current == profile) return;
    profile = current;
    [preferences setInteger:profile forKey:save_key];
}

static void tick(void) {
#ifdef RIFT_QA
    if (qa_finished || calls >= stop_at) { dirty = true; return; }
    if (qa_controls) qa_events();
#endif
    const bool frozen = waiting();
    const uint32_t before = light, was_muted = state[MUTE];
    if (!frozen) memcpy(previous, state, sizeof previous);
    // A very quick re-press still needs one release tick to create an edge.
    const uint32_t again = tapped & sent & ~KEY_POINT;
    uint32_t keys = tapped, px = pointer_x, py = pointer_y;
    tapped = 0;
    if (watching) {
        if (!tape_next(&replay, &keys, &px, &py)) die(@"Unexpected end of the replay.");
    } else if (demo) {
        const bool finished = state[MODE] == LOSS || state[MODE] == WIN;
        if (finished && state[AGE] >= RESULT_HOLD) {
            reset_game();
            return;
        }
        const bool reading = state[MODE] == DRAFT && state[AGE] < 95;
        keys = finished || reading ? 0 : rf_agent(state, STATE_WORDS, 6); // duelist
        px = py = 0;
    } else {
        for (unsigned i = 0; i < HARDWARE_KEYS; i++) keys |= key_held[i];
        if (mouse_held) keys |= KEY_MOUSE;
        if (window.keyWindow) keys |= rift_pad();
        keys &= ~again;
        tapped = again;
    }
#ifdef RIFT_QA
    qa_input(state, &keys, &px, &py);
#endif
    sent = keys;
    const uint32_t result = rf_live(keys, px, py, !watching && !demo, run, STATE_WORDS, journal, journal_words);
    if (!result || result > 3) die(@"The game refused an input.");
    state = result == 2 ? journal + STATE_WORDS : run;
    light = result == 2 ? rf_light(journal, journal_words) : 0;
    if (result == 1) tape_append(&recording, keys, px, py);
    if (watching && ++played == replay.length) {
        if (tape_hash(state, STATE_WORDS) != replay.final_hash) die(@"Replay diverged from the recorded state.");
        take_over(false);
    }
    if (!rematch) {
        if (state[MUTE] && !was_muted) rift_audio_play(0);
        if (result != 3 && state[CUES] && !state[MUTE]) rift_audio_play(state[CUES]);
    }
    if (result == 1) save_profile();

    const bool jumped = (before == 0) != (light == 0) || (before >> 16) != (light >> 16);
    const bool changed = jumped || state[MODE] != previous[MODE];
    if (jumped) memcpy(previous, state, sizeof previous);
    if (changed) mouse_held = false;
    if (changed || frozen != waiting()) set_pace();
    // Quiet menus animate at 30 Hz. Input shows at once.
#ifdef RIFT_QA
    if (calls == stop_at) dirty = true;
#endif
    if (changed || (!waiting() && (keys || state[MODE] == PLAY || state[AGE] % 2 == 0))) dirty = true;
}

// How far to draw from the previous tick to the current one.
static uint32_t blend(bool smooth) {
    const bool continuous = state[MODE] == PLAY && previous[MODE] == PLAY &&
                            state[ROOM] == previous[ROOM] && state[TIME] - previous[TIME] == 1;
    return smooth && continuous ? (uint32_t)(MAX(backlog, 0.0) * WHOLE) : WHOLE;
}

static void refresh(CFTimeInterval now, CFTimeInterval target) {
    if (closed) return;
#ifdef RIFT_QA
    const CFTimeInterval began = CACurrentMediaTime();
#endif
    // A transient ProMotion dip must never send the interpolated hero backwards.
    static unsigned slow;
    static bool smooth;
    if (target - now < 0.0155) {
        if (!smooth) backlog = MAX(backlog, 0.0);
        slow = 0;
        smooth = true;
    } else if (smooth && ++slow >= 4) {
        smooth = false;
    }
    // Resume with one tick. As on web, a fractional offset keeps timestamp
    // jitter at 120 Hz from moving callbacks across whole simulation ticks.
    backlog = last ? MIN(backlog + MAX(now - last, 0.0) * TICK_RATE, (double)MAX_TICKS) : 1 + 5.0 / 12;
    last = now;
    // Without interpolation, rounding up the last quarter keeps timestamp jitter from alternating 0 and 2 ticks.
    const double early = smooth ? 0 : 0.25;
    const bool same_tick = backlog + early < 1;
    for (; backlog + early >= 1; backlog -= 1) tick();

    const uint32_t alpha = same_tick && shown_alpha == WHOLE ? WHOLE : blend(smooth);
    if (alpha != shown_alpha) dirty = true;
    if (!dirty || !present(alpha, target)) return;
#ifdef RIFT_QA
    const double work = CACurrentMediaTime() - began;
    qa_frame(state, surfaces[0], alpha, work, target);
#endif
}

static void set_visible(bool visible) {
    display_link.paused = !visible;
    rift_audio_set_paused(!visible);
    last = 0;
    if (visible) return;
    lose_focus();
    trim_surfaces();
}

// Input

// Physical positions, so the controls keep their shape on every layout.
static uint32_t key_mask(unsigned short code) {
    switch (code) {
    case kVK_LeftArrow: case kVK_ANSI_A: return KEY_LEFT;
    case kVK_RightArrow: case kVK_ANSI_D: return KEY_RIGHT;
    case kVK_UpArrow: case kVK_ANSI_W: return KEY_UP;
    case kVK_DownArrow: case kVK_ANSI_S: return KEY_DOWN;
    case kVK_ANSI_Z: case kVK_ANSI_J: return KEY_STRIKE;
    case kVK_ANSI_X: case kVK_ANSI_K: case kVK_Space: return KEY_EVADE;
    case kVK_ANSI_C: case kVK_ANSI_L: return KEY_FLARE;
    case kVK_Return: case kVK_ANSI_KeypadEnter: return KEY_ENTER;
    case kVK_Escape: case kVK_ANSI_P: return KEY_BACK;
    case kVK_ANSI_1: case kVK_ANSI_Keypad1: return KEY_ONE;
    case kVK_ANSI_2: case kVK_ANSI_Keypad2: return KEY_TWO;
    case kVK_ANSI_3: case kVK_ANSI_Keypad3: return KEY_THREE;
    case kVK_ANSI_M: return KEY_QUIET;
    case kVK_ANSI_R: return 1 << 14;
    case kVK_ANSI_B: return 1 << 15;
    default: return 0;
    }
}

@implementation Stage
- (BOOL)isOpaque { return YES; }
- (BOOL)acceptsFirstResponder { return YES; }

- (void)fit {
    NSSize size = [self convertSizeToBacking:self.bounds.size];
    CGFloat scale = MIN(size.width / WIDTH, size.height / HEIGHT);
    CGFloat w = MAX(1, round(WIDTH * scale)), h = MAX(1, round(HEIGHT * scale));
    // Whole backing pixels, so the edges stay sharp.
    picture.frame = [self convertRectFromBacking:NSMakeRect(floor((size.width - w) / 2),
                                                            floor((size.height - h) / 2), w, h)];
}
- (void)setFrameSize:(NSSize)size { [super setFrameSize:size]; [self fit]; }
- (void)viewDidChangeBackingProperties { [super viewDidChangeBackingProperties]; [self fit]; }

// Follows the pointer. Returns false in the bars, where only a held button keeps aiming, at the edge.
- (bool)point:(NSEvent *)event {
    NSPoint p = [self convertPoint:event.locationInWindow fromView:nil];
    NSRect area = picture.frame;
    double x = floor((p.x - NSMinX(area)) * WIDTH / NSWidth(area));
    double y = floor((NSMaxY(area) - p.y) * HEIGHT / NSHeight(area)); // AppKit starts at the bottom.
    bool inside = x >= 0 && x < WIDTH && y >= 0 && y < HEIGHT;
    const bool moved = x != pointer_x || y != pointer_y;
    if (inside || mouse_held) {
        pointer_x = (uint32_t)MIN(MAX(x, 0.0), WIDTH - 1.0);
        pointer_y = (uint32_t)MIN(MAX(y, 0.0), HEIGHT - 1.0);
    }
    if (inside && (moved || event.type == NSEventTypeLeftMouseDown)) tapped |= KEY_POINT;
    return inside;
}

// The click that activates the window never gets here, so it cannot strike.
- (void)mouseDown:(NSEvent *)event {
    if (demo || watching) {
        take_over(false);
        return;
    }
    const bool inside = [self point:event];
    const bool top = inside && state[MODE] == HOME && pointer_y < 60;
    if (top && pointer_x >= 900) {
        toggle_fullscreen();
    } else if (!inside || (top && pointer_x < 849) || (event.modifierFlags & NSEventModifierFlagShift)) {
        // The bars, the title strip and Shift move the window.
        if (!fullscreen) [window performWindowDragWithEvent:event];
    } else {
        mouse_held = true;
        tapped |= KEY_MOUSE;
    }
}
- (void)mouseUp:(NSEvent *)event { (void)event; mouse_held = false; }
- (void)rightMouseDown:(NSEvent *)event { if ([self point:event]) tapped |= KEY_FLARE; }
- (void)mouseMoved:(NSEvent *)event { [self point:event]; }
- (void)mouseDragged:(NSEvent *)event { [self point:event]; }
- (void)rightMouseDragged:(NSEvent *)event { [self point:event]; }

- (void)keyDown:(NSEvent *)event { // Never passed on, because an unhandled key beeps.
    const unsigned short code = event.keyCode;
    if (event.ARepeat || code >= HARDWARE_KEYS || (event.modifierFlags & NSEventModifierFlagCommand)) return;
    const uint32_t mask = key_mask(code);
    if (code == kVK_ANSI_V) { save_replay(); return; }
    if (demo || watching) {
        if (code == kVK_Escape || mask == KEY_ENTER) take_over(code == kVK_Escape);
        return;
    }
    // Escape has nothing to leave on the title screen except full screen.
    if (code == kVK_ANSI_F || (code == kVK_Escape && fullscreen && state[MODE] == HOME)) {
        toggle_fullscreen();
        return;
    }
    key_held[code] = mask;
    tapped |= mask;
}
- (void)keyUp:(NSEvent *)event {
    if (event.keyCode < HARDWARE_KEYS) key_held[event.keyCode] = 0;
}
- (void)flagsChanged:(NSEvent *)event { // AppKit drops key-ups while Command is down.
    if (event.modifierFlags & NSEventModifierFlagCommand) release_inputs();
}
@end

// Window

// Without a frame, AppKit normally declines keyboard focus and looks for title-bar buttons.
@implementation RiftWindow
- (BOOL)canBecomeKeyWindow { return YES; }
- (BOOL)canBecomeMainWindow { return YES; }
- (void)performClose:(id)sender { (void)sender; [self close]; }
- (void)toggleFullScreen:(id)sender { (void)sender; toggle_fullscreen(); }
- (BOOL)validateMenuItem:(NSMenuItem *)item {
    if (item.action == @selector(performClose:)) return YES;
    return !self.miniaturized && !(fullscreen && item.action == @selector(miniaturize:));
}
@end

static void open_menus(void) {
    NSMenu *bar = [NSMenu new], *app = [NSMenu new], *view = [[NSMenu alloc] initWithTitle:@"Window"];
    [bar addItemWithTitle:@"Riftfall" action:nil keyEquivalent:@""].submenu = app;
    [bar addItemWithTitle:@"Window" action:nil keyEquivalent:@""].submenu = view;
    [app addItemWithTitle:@"Quit Riftfall" action:@selector(terminate:) keyEquivalent:@"q"];
    [view addItemWithTitle:@"Full Screen" action:@selector(toggleFullScreen:) keyEquivalent:@"f"]
        .keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagControl;
    [view addItemWithTitle:@"Minimize" action:@selector(miniaturize:) keyEquivalent:@"m"];
    [view addItemWithTitle:@"Close" action:@selector(performClose:) keyEquivalent:@"w"];
    for (NSMenuItem *item in view.itemArray) item.target = window;
    NSApp.mainMenu = bar;
}

static void open_window(void) {
    NSWindow.allowsAutomaticWindowTabbing = NO; // Also keeps tab commands out of the menus.
    const NSRect content = NSMakeRect(0, 0, WIDTH, HEIGHT);
    const NSWindowStyleMask style = NSWindowStyleMaskBorderless | NSWindowStyleMaskClosable |
                                    NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable;
    window = [[RiftWindow alloc] initWithContentRect:content styleMask:style
                                             backing:NSBackingStoreBuffered defer:NO];
    window.releasedWhenClosed = NO; // ARC owns it.
    window.restorable = NO;
    window.title = @"Fractara · Riftfall";
    window.contentAspectRatio = content.size;
    window.contentMinSize = NSMakeSize(WIDTH / 2, HEIGHT / 2);
    window.backgroundColor = NSColor.blackColor;
    window.colorSpace = NSColorSpace.sRGBColorSpace;

    CALayer *bars = [CALayer layer];
    bars.backgroundColor = CGColorGetConstantColor(kCGColorBlack);
    bars.opaque = YES;
    picture = [CALayer layer];
    picture.opaque = YES;
    picture.actions = @{@"contents": NSNull.null, @"bounds": NSNull.null, @"position": NSNull.null}; // No fades.
    [bars addSublayer:picture];
    stage = [[Stage alloc] initWithFrame:content];
    // Set in this order, the view hosts our layer and AppKit makes no bitmap for it.
    stage.layer = bars;
    stage.wantsLayer = YES;
    const NSTrackingAreaOptions tracking =
        NSTrackingMouseMoved | NSTrackingActiveInKeyWindow | NSTrackingInVisibleRect;
    [stage addTrackingArea:[[NSTrackingArea alloc] initWithRect:NSZeroRect options:tracking owner:stage userInfo:nil]];
    window.contentView = stage;
    [stage fit]; // The view has no display scale until it joins the window.
    [window makeFirstResponder:stage];
    [window center];
    window.delegate = host;

    display_link = [stage displayLinkWithTarget:host selector:@selector(displayRefreshed:)];
    // Common modes keep the game moving while AppKit tracks a resize.
    [display_link addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];
}

static void load_art(void) {
    NSString *path = [NSBundle.mainBundle pathForResource:@"game" ofType:@"rpk"];
    NSData *packed = path ? [NSData dataWithContentsOfFile:path options:NSDataReadingMappedIfSafe error:nil] : nil;
    uint32_t bytes = 0;
    if (packed.length <= sizeof bytes) die(@"game.rpk is missing or truncated");
    [packed getBytes:&bytes length:sizeof bytes];
    if (bytes % sizeof *art || bytes < ART_HEADER * sizeof *art || bytes > ART_LIMIT)
        die(@"game.rpk declares an invalid size");
    art = malloc(bytes);
    if (!art) die(@"not enough memory for the artwork");
    art_words = bytes / sizeof *art;
    const uLong available = packed.length - sizeof bytes;
    uLong length = available;
    uLongf size = bytes;
    const Bytef *stream = (const Bytef *)packed.bytes + sizeof bytes;
    if (uncompress2((Bytef *)art, &size, stream, &length) != Z_OK || size != bytes || length != available)
        die(@"game.rpk is damaged");
    if (art[0] != ART_MAGIC || art[1] != art_words || art[2] != ART_VERSION)
        die(@"game.rpk does not match this version of the game");
    must("rf_prepare", rf_prepare(art, art_words, wall, PIXELS));
}

static void load_profile(void) {
    if (!persistent) return;
    const NSInteger saved = [preferences integerForKey:save_key];
    if (saved > 0 && saved <= UINT32_MAX) profile = (uint32_t)saved; // Blood checks the rest.
}

@implementation Host
- (void)displayRefreshed:(CADisplayLink *)sender { refresh(sender.timestamp, sender.targetTimestamp); }

- (void)applicationDidFinishLaunching:(NSNotification *)note {
    (void)note;
    @autoreleasepool { load_art(); }
    journal_words = rf_log_words();
    journal = calloc(journal_words, sizeof *journal);
    if (!journal) die(@"Not enough memory for Last Light.");
#ifdef RIFT_QA
    qa_start();
#endif
    load_profile();
    open_window();
    open_menus();
    reset_game();
    if (rematch) {
        while (watching) tick();
        if (state[MODE] != LOSS) die(@"Last Light requires a defeat.");
        rematch = false;
    }
    rift_audio_start(art, art_words);
    const CFTimeInterval now = CACurrentMediaTime();
    refresh(now, now + 1.0 / TICK_RATE); // The window opens on the title, not on black.
#ifdef RIFT_QA
    // A hidden window stops the real display link. Keep the trial visible
    // without taking the keyboard, pointer or focus from another application.
    window.ignoresMouseEvents = YES;
    window.level = NSFloatingWindowLevel;
    [window orderFrontRegardless];
#else
    [window makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES]; // Started from a terminal, it opens behind otherwise.
#endif
}

- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)app { (void)app; return YES; }
- (BOOL)applicationSupportsSecureRestorableState:(NSApplication *)app { (void)app; return YES; }
- (void)applicationWillTerminate:(NSNotification *)note {
    (void)note;
    closed = true;
    [display_link invalidate];
    rift_audio_stop();
    free(journal);
    tape_clear(&recording);
    tape_clear(&replay);
}
- (void)applicationDidChangeScreenParameters:(NSNotification *)note {
    (void)note;
    NSScreen *screen = window.screen ?: NSScreen.mainScreen;
    if (fullscreen && screen) [window setFrame:screen.frame display:YES];
    set_pace();
}

- (void)windowDidResignKey:(NSNotification *)note { (void)note; lose_focus(); }
- (void)windowDidChangeScreen:(NSNotification *)note { (void)note; set_pace(); }
- (void)windowDidChangeOcclusionState:(NSNotification *)note {
    (void)note;
    if (!closed) set_visible(window.occlusionState & NSWindowOcclusionStateVisible);
}
@end

// Every option is for development, so each one leaves the player's save alone.
static bool read_launch(int argc, char **argv) {
    seed = arc4random();
    for (int i = 1; i < argc; i++) { // Xcode adds arguments of its own.
        if (!strcmp(argv[i], "--replay") || !strcmp(argv[i], "--rematch")) {
            rematch = !strcmp(argv[i], "--rematch");
            if (++i >= argc || demo || watching) return false;
            @autoreleasepool {
                NSString *path = [NSString stringWithUTF8String:argv[i]];
                NSData *file = [NSData dataWithContentsOfFile:path options:NSDataReadingMappedIfSafe error:nil];
                if (!file || !tape_open(&replay, file.bytes, file.length)) return false;
            }
            seed = replay.seed;
            profile = replay.profile;
            watching = true;
        } else if (!strcmp(argv[i], "--demo")) {
            if (watching) return false;
            demo = true;
        } else if (!strcmp(argv[i], "--seed")) {
            if (watching || ++i >= argc || argv[i][0] < '0' || argv[i][0] > '9') return false;
            char *end;
            const unsigned long long value = strtoull(argv[i], &end, 10);
            if (*end || value > UINT32_MAX) return false;
            seed = (uint32_t)value;
        } else if (strcmp(argv[i], "--fresh")) {
            continue;
        }
        persistent = false;
    }
    return true;
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (!read_launch(argc, argv)) {
            fputs("riftfall: expected a valid --replay or --rematch file or [--demo] [--seed 0..4294967295]\n", stderr);
            return 2;
        }
        [NSUserDefaults.standardUserDefaults registerDefaults:@{@"NSTreatUnknownArgumentsAsOpen": @NO}];
        [NSApplication sharedApplication];
        host = [Host new];
        NSApp.delegate = host;
        [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular]; // Also outside an app bundle.
        [NSApp run];
    }
    return 0;
}
