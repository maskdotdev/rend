// The native Mac session host for all presenters: display, clock, input and storage. Blood owns
// the game, its interface and every pixel. The compositor scales one fixed picture, except that a list of
// quads is drawn at the full resolution of the display. Main thread only.
// Only developer builds enable REND_QA for tests, REND_PREVIEW for reload or REND_TRIAL for signed updates.
#import <Cocoa/Cocoa.h>
#import <Carbon/Carbon.h> // Virtual key constants only.
#import <IOSurface/IOSurface.h>
#import <QuartzCore/QuartzCore.h>
#import <QuartzCore/CADisplayLink.h>
#include <stdalign.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <zlib.h>
#include "project.h" // Generated from the game's export.json.
#include "game.h"    // Generated from its Blood exports.
#ifdef REND_QUADS
#include "pixel_quads.h"
static uint32_t *packets; // The list on screen, in memory that the graphics card reads, or a copy of all that the game drew.
#ifdef REND_PIECES
#include "pixel_pieces.h"
#endif
#ifdef REND_LIBRARY
#include "pixel_named.h"
#endif
#elif defined REND_PACKED
#include "pixel_packets.h"
static alignas(16) uint32_t packets[REND_FRAME_WORDS];
#endif
#ifdef REND_PREVIEW
#include <fcntl.h>
#include "pixel_preview.h"
#endif
#include "pixel_devices.h"
#include "pixel_tape.h"
#ifdef TAPE_BAG
#include "pixel_saves.h"
#endif
#if TAPE_QUEUE
#include "../../export/messages.h"
#endif

_Static_assert(__BYTE_ORDER__ == __ORDER_LITTLE_ENDIAN__, "the archive and pixels are little endian");

enum {
    WIDTH = REND_WIDTH, HEIGHT = REND_HEIGHT, PIXELS = WIDTH * HEIGHT, PITCH = WIDTH * 4,
    WORDS = REND_WORDS, WORLD = REND_WORLD_SPAN, // A struct counts as one element, a world of words as all of them.
    HISTORY = REND_HISTORY, WALL = REND_BACKDROP ? PIXELS : 0, OUTPUTS = 16,
    SURFACES = 3, QUIET_SURFACES = 2, HARDWARE_KEYS = 128, ART_LIMIT = 64 * 1024 * 1024, // Bytes.
    TICK_RATE = 60, WHOLE = 256,
    QUIET_TICKS = TICK_RATE, // Without action, before the pool shrinks.
    FIRST_RESUBMIT = 4, RESUBMIT_INTERVAL = 16, // Busy refreshes in a row.
    BUTTONS_LINGER = 2 // Seconds with the pointer at rest beside the window's buttons.
};
#ifdef TAPE_MESSAGE_WORDS
// Where a typed world keeps its messages in the history, after the notes of a bot. See engine/src/play.blood.
enum { ARRIVED = 32, SENT, OUTBOX, INBOX = OUTBOX + TAPE_MESSAGE_WORDS }; // Two lengths, then their words.
_Static_assert(HISTORY >= INBOX + TAPE_BATCH, "the messages of a tick must fit");
#endif
// What the game reports after every tick. The rest of its output is private.
enum { FLAGS, KEYS, PROFILE, CUES, VISIBLE, ROUTE, HELD };
enum { TAPS = 1, PACE };                    // rend.pacing keeps the clock and the presses no tick has seen.
enum {
    RECORD = 1 << 0, SAVE = 1 << 1, RELEASE = 1 << 2, DIRTY = 1 << 3, SMOOTH = 1 << 4, FAST = 1 << 5,
    MUTED = 1 << 6, RESTART = 1 << 7, REMATCH = 1 << 8, DISPOSABLE = 1 << 9, CANCEL = 1 << 11, HOME = 1 << 12
};
enum { SEEDED, LIVE, DEMO, REPLAY };        // What a session may do, fixed when it opens.
enum { PLAYER, SPECTATOR, RECORDING };      // Where the inputs of a tick come from.
enum { MOUSE_ROUTE = 0, PAD_ROUTE = 2, MAC_HID = 1 };
// See engine/src/window.blood for these. The size is in points.
enum { TOGGLE_FULLSCREEN = 1, MOVE_WINDOW, SHOW_SETTINGS, MINIMIZE_WINDOW, CLOSE_WINDOW, NEAR_BUTTONS };
enum { BUTTONS_WIDTH = 120, BUTTONS_HEIGHT = 54 };

@interface PixelWindow : NSWindow
@end

@interface Stage : NSView
- (void)fit;
@end

@interface Host : NSObject <NSApplicationDelegate, NSWindowDelegate>
@end

static Host *host; // AppKit's delegate references are weak.
static PixelWindow *window;
static Stage *stage;
#ifdef REND_QUADS
static CAMetalLayer *picture; // Covers the stage, bars included.
#else
static CALayer *picture; // Covers the viewport. The black layer behind it shows as bars.
#endif
#ifdef TAPE_SCREEN
static uint32_t stage_width = WIDTH, stage_height = HEIGHT;
static bool resizing; // The run begins once more with another size, because it has no input yet. What somebody typed stays.
#define ROUTE_X(x) ((x) | stage_width << 16)
#define ROUTE_Y(y) ((y) | stage_height << 16)
#else
enum { stage_width = WIDTH, stage_height = HEIGHT };
#define ROUTE_X(x) (x)
#define ROUTE_Y(y) (y)
#endif
static NSRect viewport; // Where the game is on the stage.
static CALayer *buttons; // The window's own, in the top left corner and clear until the pointer comes near.
static uint32_t buttons_shown; // The state their picture was drawn for.
static CADisplayLink *display_link;
__attribute__((unused)) static IOSurfaceRef surfaces[SURFACES]; // Most recently shown first. Quads need none.
static unsigned surface_count, surface_limit = SURFACES, busy;
#ifndef REND_QUADS
static bool saw_second_in_use; // Has the compositor acquired surfaces[1] since its last submission?
#endif

static alignas(16) uint32_t run[WORDS], previous[WORDS], history[HISTORY ?: 1], wall[WALL ?: 1], out[OUTPUTS];
static uint32_t flags; // Those of the last tick. Drawing has its own.
static uint32_t route; // Names the screen the player is looking at, for hit testing.
static uint32_t no_art, *art = &no_art, art_words; // Kept until exit, because audio reads it too.
static uint32_t seed, profile;
static bool fixed_seed, demo, fullscreen, closed, dirty, watching, rematch;
#ifdef TAPE_BAG
static uint32_t opening[2 + TAPE_MESSAGE_WORDS], opening_words; // The message with the save that a run starts from.
static bool opening_due; // The first recorded tick repeats it, so a recording needs no save.
#else
static NSString *const save_key = @REND_SAVE;
#endif
static bool persistent = sizeof REND_SAVE > 1; // A game without a key keeps nothing.
static PixelTape recording, replay;
static uint32_t played;

#if defined REND_TYPED_PRACTICE || TAPE_QUEUE || defined REND_HANDS
enum { WAITING = 1 << 10, WON = 1 << 14, LOST = 1 << 15 }; // More of the game's flags.
#endif
#ifdef REND_TYPED_PRACTICE
// Practice from a recorded loss. The recording is verified to its end first and is never written again.
enum { PRACTICE_OPEN, PRACTICE_REWIND, PRACTICE_FORWARD };
typedef struct {
    alignas(16) uint32_t run[WORDS];
    alignas(16) uint32_t previous[WORDS];
    alignas(16) uint32_t history[HISTORY ?: 1];
    alignas(16) uint32_t out[OUTPUTS];
#ifdef REND_HANDS
    hands_Hands hands;
#endif
#ifdef REND_AXES
    uint32_t axes[2]; // What this world knows of the controllers.
#endif
} Moment;
static PixelTape checkpoint_input; // Borrows the replay with its cursor at the checkpoint.
static size_t replay_bytes;
static Moment checkpoint, loss;            // Just before input practice_at, and the verified end.
static uint32_t practice_at = UINT32_MAX;  // UINT32_MAX lets the game choose.
static uint32_t practice_length;           // Inputs before the run was over.
static bool practice;                      // Set at launch and kept until exit.
static bool at_loss;                       // The recorded end is on screen. Nothing moves there.
static uint32_t stale_pad;                 // Controller input held since before this try.
static CATextLayer *hint;
#if defined REND_TYPING || defined REND_HANDS || defined REND_AXES || defined REND_KEYBOARD
static uint32_t practice_words; // What the recording heard at that input, until the first press takes it.
#endif
#endif

static const uint32_t key_masks[HARDWARE_KEYS] = REND_KEYS; // By position, so controls keep their shape on every layout.
static uint32_t key_held[HARDWARE_KEYS]; // The game input each physical key is holding.
static uint32_t pointer_x, pointer_y;
static bool mouse_held;
static bool pointed; // The mouse is known to be at pointer_x and pointer_y.
// Where the last event was, for the window's buttons. A click that takes over a replay moves only these.
static uint32_t cursor_x, cursor_y, view_x, view_y; // In the picture and in points from the view's top left.
static bool in_picture, in_view;
static CFTimeInterval stirred; // When the pointer last did something.
static CFTimeInterval fought;  // When the last fight ended.
static bool guarded;           // The window's buttons are off since then.
static uint32_t hovered, armed; // The game's own button in the last picture, and any button a press began on.
static uint32_t pad_down, pad_masks[PAD_BUTTONS];

static CFTimeInterval last; // The refresh the game has reached, or 0 while its clock is stopped.
static uint32_t pace[PACE];
static uint32_t shown_alpha = WHOLE;

#if defined(REND_QA) || defined(REND_PREVIEW)
static bool read_front(uint32_t *bgra); // Copies the picture shown last.
#endif

#ifdef REND_QA
#include "pixel_qa.h"
#elif defined REND_TRIAL
#include "pixel_trial.h"
#else
#define preferences NSUserDefaults.standardUserDefaults
#endif

#if TAPE_QUEUE
static void report_rest(void); // Tells whoever speaks for the server that play stopped or goes on.
#endif
#ifdef REND_TYPING
static void typing_fit(void); // Text fields follow the picture.
static void line_next(id from, bool back);
#endif
#ifdef REND_HANDS
static void hands_changed(void); // The window has another size.
#else
static inline void hands_changed(void) {}
#endif

static _Noreturn void die(NSString *why) {
    closed = true; // An alert runs its own event loop. Keep the game out of it.
    display_link.paused = YES;
#if TAPE_QUEUE
    report_rest();
#endif
    NSLog(@"%s: %@", REND_NAME, why);
#ifdef TAPE_BAG
    bag_flush(); // Progress made before the failure still counts.
#endif
#ifdef REND_TRIAL
    if (trial_pending()) trial_fail(why, 1);
#endif
#ifndef REND_QA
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

#define SESSION run, WORLD, history, HISTORY, previous, WORLD, out, OUTPUTS

// The window's buttons

// Blood draws the window's buttons and says which one is under the pointer. A game may draw its own instead.
static uint32_t over_buttons(void) {
    const NSSize size = stage.bounds.size;
    const uint32_t over =
        in_view ? rend_buttons_at(flags, view_x, view_y, (uint32_t)size.width, (uint32_t)size.height) : 0;
    // A player still clicking as a fight ends must not close the window. The buttons come back once half a
    // second has passed without a press and the pointer is seen off them.
    if (guarded && in_view && (!over || over == NEAR_BUTTONS) && CACurrentMediaTime() - fought > 0.5) guarded = false;
    return guarded ? 0 : over;
}

// There are no settings here, so that press belongs to the game, like any answer this player does not know.
static uint32_t over_picture(void) {
    const uint32_t own = in_picture ? rend_route(route, MOUSE_ROUTE, ROUTE_X(cursor_x), ROUTE_Y(cursor_y)) : 0;
    return own == SHOW_SETTINGS || own > CLOSE_WINDOW ? 0 : own;
}

static uint32_t under_pointer(void) {
    const uint32_t button = over_buttons();
    return button && button != NEAR_BUTTONS ? button : over_picture();
}

// Runs on every refresh, because a fight can start under a pointer at rest. Core Animation does the fading.
static void show_buttons(void) {
    const uint32_t over = mouse_held && !buttons.opacity ? 0 : over_buttons(); // A press may stray here.
    const bool shown = over == NEAR_BUTTONS ? CACurrentMediaTime() - stirred < BUTTONS_LINGER : over != 0;
    if (buttons.opacity != shown) buttons.opacity = shown;
    if (!shown) return;
    const uint32_t button = mouse_held || over == NEAR_BUTTONS || over == MOVE_WINDOW ? 0 : over;
    const uint32_t lit = armed && armed != button ? 0 : button; // A press lights only the button it began on.
    const bool held = lit && armed;
    const uint32_t scale = window.backingScaleFactor > 1 ? 2 : 1;
    const uint32_t state = scale | (uint32_t)held << 2 | (uint32_t)fullscreen << 3 | lit << 4;
    if (state == buttons_shown) return;

    const size_t width = BUTTONS_WIDTH * scale, height = BUTTONS_HEIGHT * scale;
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef canvas = CGBitmapContextCreate(NULL, width, height, 8, width * 4, space,
        (CGBitmapInfo)kCGImageAlphaPremultipliedFirst | kCGBitmapByteOrder32Little);
    CGColorSpaceRelease(space);
    if (!canvas) return; // Without the picture, the menu still has every command.
    must("rend_buttons_draw", rend_buttons_draw(lit, held, fullscreen, scale,
                                                CGBitmapContextGetData(canvas), width * height));
    CGImageRef image = CGBitmapContextCreateImage(canvas);
    CGContextRelease(canvas);
    buttons.contentsScale = scale;
    buttons.contents = (__bridge id)image;
    CGImageRelease(image);
    buttons_shown = state;
}

// Screen

// Draws a picture and returns what names its layout for hits. That stands where a tick names the screen, which the text fields
// compare, so the name of the screen comes back at once.
static uint32_t draw_picture(uint32_t alpha, uint32_t *to) {
    const uint32_t scene = out[ROUTE];
    must("rend_draw", rend_draw(run, WORLD, history, HISTORY, previous, WORLD, art, art_words, wall, WALL,
                                alpha, to, REND_FRAME_SPAN, out, OUTPUTS));
    const uint32_t layout = out[ROUTE];
    out[ROUTE] = scene;
    return layout;
}

#ifdef REND_QUADS
static void trim_surfaces(unsigned keep) { (void)keep; } // The layer has its own.

// Returns false while the card or the display is behind. The last picture stays up, so try again next refresh.
static bool present(uint32_t alpha, CFTimeInterval until) {
    // Hidden, a window gives no pictures back, so do not ask for one. A capture still gets the list.
    const bool shown = !display_link.paused;
    uint32_t *list = quads_list(shown ? picture : nil, until - CACurrentMediaTime());
    if (!list) return false;
    uint32_t choice = 0; // see docs/drawing.md. A capture is compared with a headless picture, which moves.
#if defined(REND_DETAIL) && !defined(REND_QA)
    if (NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) choice = 1u << 18;
#endif
    const uint32_t layout = draw_picture(alpha | choice, list);
    char error[512];
#ifdef REND_PIECES
    if (!pieces_settle(list, REND_FRAME_WORDS, error)) die(@(error));
#endif
#ifdef REND_LIBRARY
    const CGSize across = picture.drawableSize;
    if (!named_settle(list, REND_FRAME_WORDS, (uint32_t)MAX(across.width, 1), (uint32_t)MAX(across.height, 1), error)) die(@(error));
#endif
#ifdef REND_PIECES_COVERS
#if defined(REND_QA) || defined(REND_PREVIEW)
    // read_front draws it again in another size, where what is left out here may show.
    static uint32_t whole[REND_FRAME_WORDS];
    memcpy(whole, list, MIN((uint64_t)REND_FRAME_WORDS, 40 + ((uint64_t)list[32] + list[33]) * 8 + 4ull * list[38]) * sizeof *list);
#endif
    const CGSize pixels = shown ? picture.drawableSize : CGSizeZero;
    if (!pieces_cover(list, REND_FRAME_WORDS, (uint32_t)pixels.width, (uint32_t)pixels.height, error)) die(@(error));
#endif
    if (shown && !quads_show(error)) die(@(error));
#if defined(REND_PIECES_COVERS) && (defined(REND_QA) || defined(REND_PREVIEW))
    packets = whole;
#else
    packets = list;
#endif
#ifdef TAPE_SCREEN
    if (list[36] != stage_width || list[37] != stage_height) {
        stage_width = list[36];
        stage_height = list[37];
        [stage fit];
    }
#endif
    shown_alpha = alpha;
    route = layout;
    hovered = over_picture();
    dirty = false;
    return true;
}
#else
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
static void trim_surfaces(unsigned keep) {
    unsigned kept = MIN(surface_count, keep);
    for (unsigned i = kept; i < surface_count; i++) {
        if (IOSurfaceIsInUse(surfaces[i])) surfaces[kept++] = surfaces[i];
        else CFRelease(surfaces[i]);
    }
    surface_count = kept;
    if (keep < 2) saw_second_in_use = kept > 1; // Otherwise surfaces[1] has not moved.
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

// Every surface is in use and the pool may not grow.
static bool pool_full(unsigned index) { return index == surface_count && index >= surface_limit; }

// Returns false while the pool is full. The last picture stays up, so try again next refresh.
static bool present(uint32_t alpha, CFTimeInterval target) {
    bool front_in_use = surface_count && IOSurfaceIsInUse(surfaces[0]);
    unsigned index = next_surface();
    // Give the compositor a bounded chance to return a surface before skipping.
    const CFTimeInterval until = MIN(target + 0.001, CACurrentMediaTime() + 0.0045);
    while (pool_full(index) && !stage.inLiveResize && CACurrentMediaTime() < until) {
        usleep(100);
        index = next_surface();
    }
    if (pool_full(index)) {
        if (++busy % RESUBMIT_INTERVAL == FIRST_RESUBMIT) resubmit();
        return false;
    }
    busy = 0;

    IOSurfaceRef surface = index < surface_count ? surfaces[index] : create_surface();
    if (index == surface_count) surface_count++;
    if (IOSurfaceLock(surface, 0, NULL)) die(@"could not lock a surface");
    uint32_t *pixels = IOSurfaceGetBaseAddress(surface);
#ifdef REND_PACKED
    uint32_t *frame = packets;
#else
    uint32_t *frame = pixels;
#endif
    const uint32_t layout = draw_picture(alpha, frame);
#ifdef REND_PACKED
    char error[512];
    if (!packet_present(frame, pixels, error)) die(@(error));
#endif
    route = layout;
    hovered = over_picture();
    must("rend_window_draw", rend_window_draw(route, hovered, fullscreen, pixels, PIXELS));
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

#endif

#if defined(REND_QA) || defined(REND_PREVIEW)
__attribute__((unused)) static bool read_front(uint32_t *bgra) {
#ifdef REND_QUADS
    // Drawn once more in the size of the stage, because nothing can read what the screen has.
    char error[512];
    return packets && packet_present(packets, bgra, error);
#else
    if (!surface_count || IOSurfaceLock(surfaces[0], kIOSurfaceLockReadOnly, NULL)) return false;
    memcpy(bgra, IOSurfaceGetBaseAddress(surfaces[0]), PIXELS * 4);
    IOSurfaceUnlock(surfaces[0], kIOSurfaceLockReadOnly, NULL);
    return true;
#endif
}
#endif

// Only action asks for the display's full rate. The simulation always runs at 60 Hz.
static void set_pace(void) {
    const float most = MAX((window.screen ?: NSScreen.mainScreen).maximumFramesPerSecond, TICK_RATE);
    const float rate = flags & FAST ? most : TICK_RATE;
    display_link.preferredFrameRateRange = CAFrameRateRangeMake(rate, rate, rate);
}

// The window moved or the pointer did. The next event finds it again.
static void pointer_left(void) {
    in_picture = in_view = pointed = false;
    if (hovered) dirty = true;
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
    pointer_left();
}

static void press_window_button(uint32_t button) {
    if (button == TOGGLE_FULLSCREEN) toggle_fullscreen();
    else if (button == CLOSE_WINDOW) [window close];
    else if (!fullscreen) {
        [window miniaturize:nil];
        pointer_left();
    }
}

// Game

static bool fighting(void) { return (flags & (FAST | HOME)) == FAST; } // As in engine/src/window.blood.

static void read_flags(void) {
    const bool was = fighting();
    flags = out[FLAGS];
    if (!was || fighting()) return;
    guarded = true;
    fought = CACurrentMediaTime();
}

#ifdef REND_KEYBOARD
#include "pixel_keyboard.h"
#define APART(code) apart_masks[code]
#define APART_HELD(code) apart_held[code]
#else
#define APART(code) 0
#define APART_HELD(code) 0
#endif

static void release_inputs(bool leaving) {
    memset(key_held, 0, sizeof key_held);
    mouse_held = false;
    pad_down = 0;
    rend_cancel(REND_BLUR, leaving, pace, PACE);
#ifdef REND_KEYBOARD
    board_release();
#endif
}

#ifdef TAPE_BAG
static uint32_t deliver_opening(void) {
    memcpy(history + INBOX, opening, opening_words * sizeof *opening);
    return history[ARRIVED] = opening_words;
}
#endif

#if TAPE_QUEUE
#include "pixel_messages.h"
#endif
#ifdef REND_ROOM
#include "pixel_room.h"
#endif
#ifdef REND_TYPING
#include "pixel_typing.h"
#endif
#ifdef REND_HANDS
#include "pixel_hands.h"
#endif
#ifdef REND_AXES
#include "pixel_axes.h"
#endif

#if defined REND_REELS && !defined REND_TYPED_PRACTICE
#define REND_REEL
#include "pixel_reel.h"
#endif

// The recording so far, as a file. The run goes on, and the next call or tick ends what this points to.
static const uint32_t *recorded(size_t *bytes) {
#ifdef REND_REEL
    if (reeling) return reel_bytes(bytes);
#endif
    return tape_bytes(&recording, run, bytes);
}

static void reset_game(void) {
    const uint32_t version = watching ? replay.version : REND_TAPE_VERSION;
    const uint32_t access = persistent ? LIVE : demo ? DEMO : watching ? REPLAY : SEEDED;
#if TAPE_QUEUE
    messages_open();
#endif
#ifdef REND_HANDS
    hands_open(watching ? &replay : hands_from);
#endif
#ifdef REND_AXES
    axes_open();
#endif
#ifdef TAPE_BAG
    if (watching) opening_words = tape_first(&replay, TAPE_BAG, opening);
    opening_due = deliver_opening() != 0;
    if (rend_open(seed, profile, version, access, SESSION) != 1)
        die(persistent && opening_words ? @"The game cannot read its save. Nothing was changed."
                                        : @"The game refused to start this run.");
    // Keep the original opening for the tape even if its migration reaches disk first.
    if (persistent && opening_due && opening[2] != REND_SAVE_SCHEMA)
        bag_save(history + OUTBOX, history[SENT]);
#else
    must("rend_open", rend_open(seed, profile, version, access, SESSION));
#endif
    tape_start(&recording, seed, rend_profile(run, WORLD));
    recording.version = version;
#ifdef REND_REEL
    reel_start();
#endif
    read_flags();
    release_inputs(false);
    set_pace();
    dirty = true;
#if TAPE_QUEUE
    report_rest();
#endif
#ifdef REND_TYPING
#ifdef TAPE_SCREEN
    if (!resizing)
#endif
    typing_open();
    typing_read();
#endif
}

static void take_over(bool home) {
    if (watching) tape_clear(&replay);
    demo = watching = pointed = false; // As in a page, the next event says where the mouse is.
    release_inputs(false);
    if (home) {
        profile = 0;
#ifdef TAPE_BAG
        opening_words = 0;
#endif
        reset_game();
        return;
    }
    hands_changed(); // From here on it has the size of this window.
#ifdef REND_TYPING
    typing_open();
    typing_read();
#endif
}

// Use a system file chooser only on request. The display link may keep
// running during the panel, so snapshot this exact tape before showing it.
static void save_replay(void) {
    size_t n;
#ifdef REND_TYPED_PRACTICE
    const uint32_t *bytes = practice ? replay.words : recorded(&n);
    if (practice) n = replay_bytes;
#else
    const uint32_t *bytes = recorded(&n);
#endif
    if (!bytes) {
        NSAlert *alert = [NSAlert new];
        alert.messageText = @"No replay available";
        alert.informativeText = recording.length >= TAPE_MAX_TICKS
            ? @"This session exceeded the replay limit. Reopen the game to start another recording."
            : @REND_TITLE " could not record all of this session.";
        [alert runModal];
        return;
    }
    NSData *snapshot = [NSData dataWithBytes:bytes length:n];
    NSSavePanel *panel = NSSavePanel.savePanel;
    uint32_t length = recording.length;
#ifdef REND_TYPED_PRACTICE
    if (practice) length = replay.length;
#endif
    panel.nameFieldStringValue = [NSString stringWithFormat:@REND_TITLE "-%u-%u." REND_TAPE_EXTENSION, seed, length];
    panel.title = @"Save a " REND_TITLE " replay";
    if ([panel runModal] != NSModalResponseOK) return;
    NSError *error = nil;
    if (![snapshot writeToURL:panel.URL options:NSDataWritingAtomic error:&error]) [NSApp presentError:error];
}

#ifdef REND_SHIFT
static bool shift_down[2]; // The keys themselves, also while a shortcut keeps them from the game.
#endif

static void lose_focus(void) {
#ifdef REND_SHIFT
    memset(shift_down, 0, sizeof shift_down); // Another window hears them go up.
#endif
    release_inputs(!demo && !watching && (flags & CANCEL));
#ifdef REND_HANDS
    hands_interrupt();
#endif
    // A typed world has no pause of its own and waits for the next press. For any other game this does nothing.
#if TAPE_QUEUE
    // What a server says goes on without this player, so a world can ask to go on as well.
    if (!demo && !watching && !REND_BLUR && !REND_CONTINUOUS) {
        rend_rest(out, OUTPUTS);
        read_flags();
    }
    report_rest();
#else
    if (!demo && !watching && !REND_BLUR) rend_rest(out, OUTPUTS);
#endif
}

#ifdef TAPE_BAG
static NSString *const unsaved = @"Your progress is not being saved.";

#ifndef REND_QA
static NSAlert *bag_alert(NSString *title, NSString *text) {
    NSAlert *alert = [NSAlert new];
    alert.messageText = title;
    alert.informativeText = text;
    return alert;
}
#endif

// A sheet leaves the main queue free. The window loses the focus to it, so the run waits.
static void bag_tell(NSString *title, NSString *text) {
    NSLog(@"%s: %@ %@", REND_NAME, title, text);
#ifndef REND_QA
    dispatch_async(dispatch_get_main_queue(), ^{ // At launch the window comes later.
        if (!closed) [bag_alert(title, text) beginSheetModalForWindow:window completionHandler:nil];
    });
#endif
}

static void bag_failed(const char *why) {
    NSString *text = @(why);
    dispatch_async(dispatch_get_main_queue(), ^{
        if (closed || bag_told) return; // On the way out, bag_leave has the last word.
        bag_told = true;
        bag_tell(unsaved, text);
    });
}

static void bag_leave(void) {
    const char *why = bag_flush();
    if (!why || bag_told) return;
    NSLog(@"%s: %@ %s", REND_NAME, unsaved, why);
#ifndef REND_QA
    [bag_alert(unsaved, @(why)) runModal];
#endif
}

// The next run starts from these words, whether or not the disk has them yet.
static void save_profile(void) {
    if (!persistent) return;
    const uint32_t count = history[SENT], *words = history + OUTBOX;
    if (!count || count > TAPE_MESSAGE_WORDS || words[0] != REND_SAVE_SCHEMA) die(@"The game made an invalid save.");
    if (opening_words == 2 + count && !memcmp(opening + 2, words, count * sizeof *words)) return;
    opening[0] = TAPE_BAG;
    opening[1] = count;
    memcpy(opening + 2, words, count * sizeof *words);
    opening_words = 2 + count;
    bag_save(words, count);
}
#else
static void save_profile(void) {
    if (!persistent || out[PROFILE] == profile) return;
    profile = out[PROFILE];
    [preferences setInteger:profile forKey:save_key];
}
#endif

// A held button keeps the meaning it was pressed with, even when that press changes the screen.
static uint32_t pad_keys(void) {
    static const uint32_t stick[] = {REND_LEFT, REND_RIGHT, REND_UP, REND_DOWN};
#ifdef REND_TYPED_PRACTICE
    const uint32_t polled = pixel_pad();
    stale_pad &= polled; // Until it is let go.
    const uint32_t down = polled & ~stale_pad, fresh = down & ~pad_down;
#else
    const uint32_t down = pixel_pad(), fresh = down & ~pad_down;
#endif
    uint32_t keys = 0;
    for (unsigned i = 0; i < PAD_BUTTONS; i++) {
        if (fresh >> i & 1) pad_masks[i] = rend_route(route, PAD_ROUTE, ROUTE_X(i), ROUTE_Y(MAC_HID));
        if (down >> i & 1) keys |= pad_masks[i];
    }
    for (unsigned i = 0; i < 4; i++) {
        if (down >> (PAD_STICK + i) & 1) keys |= stick[i];
    }
    pad_down = down;
    return keys;
}

#ifdef REND_PREVIEW
static bool preview_paused;
static uint32_t preview_keys, preview_x, preview_y;
#ifdef TAPE_MESSAGE_WORDS
static uint32_t preview_batch[TAPE_BATCH], preview_words; // What the next tick of a checkpoint heard.
#endif
#endif

#ifdef REND_TYPED_PRACTICE
static void keep_moment(Moment *to) {
    memcpy(to->run, run, sizeof run);
    memcpy(to->previous, previous, sizeof previous);
    memcpy(to->history, history, sizeof history);
    memcpy(to->out, out, sizeof out);
#ifdef REND_HANDS
    to->hands = hands;
#endif
#ifdef REND_AXES
    memcpy(to->axes, axes + AXES_KNOWN, sizeof to->axes);
#endif
}

static void restore_moment(const Moment *from) {
    memcpy(run, from->run, sizeof run);
    memcpy(previous, from->previous, sizeof previous);
    memcpy(history, from->history, sizeof history);
    memcpy(out, from->out, sizeof out);
#ifdef REND_HANDS
    [trackpad removeAllObjects]; // A finger that is still down has to land again.
    hands = from->hands;
#endif
#ifdef REND_AXES
    memcpy(axes + AXES_KNOWN, from->axes, sizeof from->axes);
#endif
}

// The window has no title bar, so a line over the picture says the same while nothing moves.
static void show_practice(void) {
    NSString *text = at_loss
        ? [NSString stringWithFormat:@"Recorded loss · R practice from input %u · [ ] earlier, later", practice_at]
        : [NSString stringWithFormat:@"Practice from input %u of %u · R retry · [ ] earlier, later · Esc recorded loss",
                                     practice_at, practice_length];
    uint32_t taken = 0; // by the game, in either word
    const unsigned short own[] = {kVK_ANSI_R, kVK_ANSI_LeftBracket, kVK_ANSI_RightBracket, kVK_Escape};
    for (unsigned i = 0; i < 4; i++) taken |= key_masks[own[i]] | APART(own[i]);
    if (taken)
        text = [@"Hold ⌥ · " stringByAppendingString:text];
    window.title = [NSString stringWithFormat:@"%@ · %@", @REND_DISPLAY, text];
    hint.string = text;
}

static void forget_inputs(void) {
    release_inputs(false);
    pace[TAPS] = 0; // Also a pause that losing the focus asked for.
    stale_pad = UINT32_MAX;
    pixel_audio_play(0);
}

// Every try begins at the checkpoint and waits for a new press.
static void practice_start(void) {
    restore_moment(&checkpoint);
    must("rend_practice", rend_practice(history, HISTORY, out, OUTPUTS));
#ifdef TAPE_MESSAGE_WORDS
    // A waiting tick leaves this batch ready for the first changed input.
    PixelTape batch = checkpoint_input;
    history[ARRIVED] = tape_messages(&batch, practice_at, history + INBOX);
#ifdef REND_KEYBOARD
    board_strip();
#endif
#if defined REND_TYPING || defined REND_HANDS || defined REND_AXES || defined REND_KEYBOARD
    practice_words = history[ARRIVED];
#endif
#endif
    PixelTape input = checkpoint_input;
    uint32_t keys;
    if (!tape_next(&input, &keys, &pointer_x, &pointer_y)) die(@"Missing practice input.");
    pointed = false;
    at_loss = false;
    forget_inputs();
    read_flags();
    set_pace();
    show_practice();
    dirty = true;
    hands_changed();
#ifdef REND_TYPING
    typing_open();
    typing_read();
#endif
}

static void practice_cancel(void) {
    restore_moment(&loss);
    out[FLAGS] &= ~(uint32_t)(FAST | SMOOTH | CANCEL); // It stands still.
    at_loss = true;
    forget_inputs();
    read_flags();
    set_pace();
    show_practice();
    dirty = true;
#ifdef REND_TYPING
    typing_open();
#endif
}

// A forward seek reuses the checkpoint. Only a backward seek must replay from the start.
static void practice_rebuild(uint32_t at) {
    PixelTape source = checkpoint_input;
    uint32_t begin = practice_at;
    if (at > begin) restore_moment(&checkpoint);
    else {
        begin = 0;
        source = replay;
        source.play_run = source.play_tick = 0;
#ifdef TAPE_MESSAGE_WORDS
        source.cursor = 0;
        history[ARRIVED] = 0;
#endif
#ifdef REND_HANDS
        hands_open(&source);
#elif defined TAPE_BAG
        history[ARRIVED] = tape_first(&source, TAPE_BAG, history + INBOX);
#endif
#ifdef REND_AXES
        axes_open();
#endif
        must("rend_open", rend_open(source.seed, source.profile, source.version, REPLAY, SESSION));
    }
    for (uint32_t i = begin; i < at; i++) {
        uint32_t keys, x, y;
        if (!tape_next(&source, &keys, &x, &y)) die(@"Unexpected end of the replay.");
#ifdef TAPE_MESSAGE_WORDS
        history[ARRIVED] = tape_messages(&source, i, history + INBOX);
#endif
#ifdef REND_AXES
        const uint32_t heard = history[ARRIVED]; // The tick takes it.
#endif
        must("rend_advance", rend_advance(keys, x, y, RECORDING, SESSION));
#ifdef REND_HANDS
        hands_heard(history[ARRIVED], true);
#endif
#ifdef REND_AXES
        axes_heard(heard);
#endif
    }
    practice_at = at;
    checkpoint_input = source;
    keep_moment(&checkpoint);
    last = 0; // The wait does not count as play.
}

static void practice_seek(uint32_t action) {
    const uint32_t at = rend_practice_at(practice_length, practice_at, action);
    if (at >= practice_length) die(@"The game chose no input to practice from.");
    if (at != practice_at) practice_rebuild(at);
    practice_start();
}
#endif

#ifdef TAPE_SCREEN
// The stage of this tick can be smaller than the one last drawn, where the pointer was.
static void aim(uint32_t *x, uint32_t *y) {
    uint32_t width = out[7] & 65535, height = out[7] >> 16; // The last size the game accepted.
    for (uint32_t i = INBOX; i < INBOX + history[ARRIVED]; i += 2 + history[i + 1]) {
        if (history[i] != TAPE_SCREEN) continue;
        width = history[i + 2];
        height = history[i + 3];
    }
    if (width) *x = MIN(*x, width - 1);
    if (height) *y = MIN(*y, height - 1);
}
#endif

static void tick(void) {
#ifdef REND_TYPED_PRACTICE
    if (at_loss) return;
#endif
#ifdef REND_QA
    if (qa_finished || calls >= stop_at) { dirty = true; return; }
    if (qa_controls) qa_events();
#endif
    const uint32_t before = flags;
    uint32_t keys = 0, px = pointer_x, py = pointer_y, source = PLAYER;
#ifdef REND_PREVIEW
    if (preview_paused) {
        source = RECORDING;
        keys = preview_keys;
        px = preview_x;
        py = preview_y;
    } else
#endif
    if (watching) {
        source = RECORDING;
        if (!tape_next(&replay, &keys, &px, &py)) die(@"Unexpected end of the replay.");
    } else if (demo) {
        source = SPECTATOR;
        px = py = 0;
    } else {
        for (unsigned i = 0; i < HARDWARE_KEYS; i++) keys |= key_held[i];
        if (mouse_held) keys |= REND_PRIMARY;
        else if (!pointed) keys |= REND_AWAY;
        if (window.keyWindow) keys |= pad_keys();
        keys = rend_keys(keys, out[HELD], REND_POINT, pace, PACE);
    }
#ifdef REND_QA
    qa_input(&keys, &px, &py);
#endif
#if defined REND_TYPED_PRACTICE && defined TAPE_MESSAGE_WORDS
    uint32_t n = 0; // practice_start may have left messages for the first press.
    if (!practice || watching) n = history[ARRIVED] = watching ? tape_messages(&replay, played, history + INBOX) : 0;
#elif defined TAPE_MESSAGE_WORDS
    uint32_t n = history[ARRIVED] = watching ? tape_messages(&replay, played, history + INBOX) : 0;
#endif
#if defined REND_PREVIEW && defined TAPE_MESSAGE_WORDS
    if (preview_words) {
        memcpy(history + INBOX, preview_batch, preview_words * sizeof *history);
        n = history[ARRIVED] = preview_words;
    }
#endif
#ifdef TAPE_BAG
    if (opening_due && !watching) n = deliver_opening(); // Again on every tick that waits for a press.
#endif
#if defined REND_TYPED_PRACTICE && (defined REND_TYPING || defined REND_HANDS || defined REND_AXES || defined REND_KEYBOARD)
    if (practice && !watching) n = history[ARRIVED] = practice_words;
#endif
#if defined REND_TYPING || defined REND_HANDS || defined REND_AXES
#ifdef REND_TYPED_PRACTICE
    const bool own = source == PLAYER && !practice_words; // What the player types, turns and touches.
#else
    const bool own = source == PLAYER;
#endif
#endif
#ifdef REND_KEYBOARD
    // While somebody practices, the input at the checkpoint brings its messages and the player their own keys.
    bool apart = source == PLAYER;
#ifdef REND_PREVIEW
    apart = apart || preview_stepping;
#endif
    const uint32_t typed = apart ? board_look() : 0;
#endif
#if TAPE_QUEUE
#ifdef REND_TYPED_PRACTICE
    const bool live = source == PLAYER && !practice;
#else
    const bool live = source == PLAYER;
#endif
    if (live) n = messages_take(keys & ~REND_AWAY);
#endif
#ifdef REND_HANDS
    n = hands_take(own);
#endif
#ifdef REND_AXES
    if (own) n = axes_take();
#endif
#ifdef REND_KEYBOARD
    n = board_add(typed);
#endif
#ifdef REND_TYPING
    const uint32_t told = n;
    if (own) n = typing_take();
#endif
#ifdef TAPE_SCREEN
    if (source == PLAYER) aim(&px, &py);
#endif
#if TAPE_QUEUE
    const uint32_t advanced = rend_advance(keys, px, py, source, SESSION);
    if (advanced != 1) messages_refused();
    must("rend_advance", advanced);
#else
    must("rend_advance", rend_advance(keys, px, py, source, SESSION));
#endif
    read_flags();
    if (flags & RESTART) {
#ifdef REND_TYPED_PRACTICE
        if (practice) { practice_start(); return; }
#endif
        // Only a typed world restarts at a press. It gets a new course, and the press begins it.
        if (source == PLAYER && !fixed_seed) seed = arc4random();
        reset_game();
#if REND_AWAY && defined TAPE_SCREEN
        if (source == PLAYER) pace[TAPS] |= keys & ~(REND_AWAY | REND_POINT); // It began at 0,0, where nothing points.
#else
        if (source == PLAYER) pace[TAPS] |= keys & ~REND_AWAY;
#endif
#ifdef REND_KEYBOARD
        if (source == PLAYER) board[TAPS] |= board[BOARD_KEYS];
#endif
        return;
    }
#ifdef REND_QA
    qa_ticked(out[KEYS], px, py);
#endif
#ifdef REND_TYPED_PRACTICE
    if (!practice) // Practice borrows the original file and never records a second tape.
#endif
#ifdef REND_REEL
    if (reeling && flags & RECORD) reel_note(out[KEYS], px, py, history + INBOX, n);
    else
#endif
#ifdef TAPE_MESSAGE_WORDS
    if (flags & RECORD) tape_record(&recording, out[KEYS], px, py, history + INBOX, n);
#else
    if (flags & RECORD) tape_append(&recording, out[KEYS], px, py);
#endif
#ifdef TAPE_BAG
    if (flags & RECORD) opening_due = false;
#endif
#if TAPE_QUEUE
    if (live && (flags & RECORD)) messages_taken();
#endif
#ifdef REND_HANDS
    if (flags & RECORD) hands_heard(n, !own);
    else hands_interrupt();
#endif
#ifdef REND_AXES
    if (flags & RECORD) axes_heard(n);
#endif
#ifdef REND_TYPING
    if (flags & RECORD) {
        if (n > told) typing_taken();
        typing_read();
    }
#endif
#if defined REND_TYPED_PRACTICE && (defined REND_TYPING || defined REND_HANDS || defined REND_AXES || defined REND_KEYBOARD)
    if (flags & RECORD && !watching) practice_words = 0;
#endif
    if (watching && ++played == replay.length) {
        if (tape_hash(run, WORDS) != replay.final_hash) die(@"Replay diverged from the recorded state.");
#ifdef REND_TYPED_PRACTICE
        if (practice) watching = false; // Moving to another input needs the tape again.
        else
#endif
        take_over(false);
#if TAPE_QUEUE
        // The end of a recording alone must never start asking a server.
        rend_rest(out, OUTPUTS);
        read_flags();
        report_rest();
#endif
    }
#ifdef REND_PREVIEW
    if (!preview_paused)
#endif
    if (!rematch) {
        if (flags & ~before & MUTED) pixel_audio_play(0);
        if (out[CUES] && !(flags & MUTED)) pixel_audio_play(out[CUES]);
    }
    if (flags & SAVE) save_profile();
    if (flags & RELEASE) mouse_held = false;
    if ((flags ^ before) & FAST) set_pace();
    if (flags & DIRTY) dirty = true;
#ifdef REND_QA
    if (calls == stop_at) dirty = true;
#endif
}

#ifdef REND_TYPED_PRACTICE
// Verifies the whole recording and keeps two moments on the way.
static void practice_open(void) {
    const bool chosen = practice_at != UINT32_MAX;
    practice_length = replay.length;
    practice_at = rend_practice_at(practice_length, practice_at, PRACTICE_OPEN);
    while (watching) {
        if (played < practice_length && (out[FLAGS] & (WON | LOST))) practice_length = played;
        if (played == practice_at) {
            checkpoint_input = replay;
            keep_moment(&checkpoint);
        }
        tick();
    }
    if (!(out[FLAGS] & LOST)) die(@"Practice needs a recording that ends in a loss.");
    keep_moment(&loss);
    if (practice_at >= practice_length) { // A script can play on after the end.
        if (chosen || !practice_length) die(@"The run was already over before this input. Practice from an earlier one.");
        practice_rebuild(rend_practice_at(practice_length, UINT32_MAX, PRACTICE_OPEN));
    }
    practice_start();
}
#endif

#ifdef TAPE_SCREEN
// Between two ticks, and never under a press. A run without an input begins once more, so that it opens with this size.
static void follow_window(void) {
    if (pace[TAPS] || mouse_held) return;
#ifdef REND_KEYBOARD
    if (board[TAPS]) return;
#endif
    bool anew = !recording.length, live = !watching && (anew || !(flags & WAITING));
#ifdef REND_TYPED_PRACTICE
    if (practice) { // It never records.
        anew = false;
        live = !(flags & WAITING);
    }
#endif
    if (!hands_resize(live)) return;
    if (anew) {
        resizing = true;
        reset_game();
        resizing = false;
    }
    pointed = false;
    pointer_x = pointer_y = 0;
    dirty = true;
}
#endif

static void send_frame(uint32_t alpha, double until, double target, double began) {
    if (!present(alpha, until)) return;
#ifdef REND_QA
    const double work = CACurrentMediaTime() - began;
    qa_frame(surfaces[0], alpha, work, target);
#else
    (void)target;
    (void)began;
#endif
#ifdef REND_QUADS
    // Overlap acquisition with the GPU. Only the empty surface is speculative. Input and drawing stay on the next tick.
    if (!display_link.paused && (flags & (FAST | SMOOTH))) quads_ask(picture);
#endif
}

#ifdef REND_QUADS
// A new refresh, hide or reload invalidates the blend. A callback can only draw, never take another tick.
static bool current_frame(double timestamp) {
    return !closed && !display_link.paused && dirty && last == timestamp;
}

static void offer_frame(uint32_t alpha, double until, double now, double target, double began, double retry) {
#ifdef REND_QA
    const double elapsed = CACurrentMediaTime() - began;
#else
    const double elapsed = 0;
#endif
    if (!display_link.paused && quads_defer(picture, retry, ^{
        const double ready = CACurrentMediaTime();
        // An opening picture can still be waiting for its list, even without a prefetched surface.
        const double deadline = retry > 0 ? retry : target - (target - now) / 8;
        if (current_frame(now) && ready < deadline)
            send_frame(alpha, 0, target, ready - elapsed);
    })) return;
    send_frame(alpha, until, target, began);
}
#endif

static void refresh(CFTimeInterval now, CFTimeInterval target) {
    if (closed) return;
#ifdef REND_QUADS
    const bool first = !last;
    const CFTimeInterval until = quads_deadline(now, target, CACurrentMediaTime(), first);
#else
    const CFTimeInterval until = target;
#endif
    show_buttons();
#ifdef REND_LIBRARY
    const CFTimeInterval uploads = CACurrentMediaTime(); // Pieces and pictures share the time.
#endif
#ifdef REND_PIECES
    char problem[512];
    if (pieces_fill(now, problem)) dirty = true;
    if (*problem) die(@(problem));
#endif
#ifdef REND_LIBRARY
    char trouble[512];
    if (named_fill(uploads, trouble)) dirty = true;
    if (*trouble) die(@(trouble));
#endif
#ifdef REND_TYPED_PRACTICE
    const float hinting = practice && (at_loss || (flags & WAITING));
    if (hint.opacity != hinting) hint.opacity = hinting;
    if (at_loss) {
        last = 0;
#ifdef REND_QUADS
        if (!dirty) quads_trim(false, now);
#endif
        if (dirty) present(WHOLE, until);
        return;
    }
#endif
#ifdef REND_PREVIEW
    if (preview_paused) {
#ifdef REND_QUADS
        if (!dirty) quads_trim(false, now);
#endif
        if (dirty) present(WHOLE, until);
        return;
    }
#endif
#ifdef REND_TRIAL
    trial_refresh();
#endif
#ifdef REND_QA
    const CFTimeInterval began = CACurrentMediaTime();
#else
    const double began = 0;
#endif
    // A transient ProMotion dip must never send the interpolated hero backwards.
    static unsigned slow;
    static bool smooth;
    if (target - now < 0.0155) {
        slow = 0;
        smooth = true;
    } else if (smooth && ++slow >= 4) {
        smooth = false;
    }
    if (!last) { // Resume with one tick.
        rend_start(pace, PACE);
        last = now - 1.0 / TICK_RATE;
    }
    const uint32_t ticks = rend_take(now - last, !smooth, pace, PACE);
    last = now;
#ifdef TAPE_SCREEN
    if (ticks) follow_window();
#endif
    for (uint32_t i = 0; i < ticks; i++) tick();

    // A quiet screen normally needs two surfaces. If the compositor holds both,
    // allow a third on the next refresh, even while the game is still quiet.
    static uint32_t quiet;
    if (busy || (flags & (FAST | SMOOTH))) quiet = 0;
    else if (quiet < QUIET_TICKS) quiet += ticks;
    surface_limit = quiet < QUIET_TICKS ? SURFACES : QUIET_SURFACES;
    if (surface_count > surface_limit) trim_surfaces(surface_limit);

    const uint32_t alpha = rend_blend(ticks, shown_alpha, smooth && (flags & SMOOTH), pace, PACE);
    if (alpha != shown_alpha) dirty = true;
#ifdef REND_QUADS
    if (!dirty) quads_trim(false, now);
#endif
    if (!dirty) return;
#ifdef REND_QUADS
    const QuadWindow timing = quads_window(now, target, first);
    if (timing.earliest > now && !display_link.paused) {
        const double arrived = CACurrentMediaTime();
        const double delay = timing.earliest - arrived;
        if (delay > (target - now) / 32) {
            // Acquire in parallel. The main thread stays free, and a late timer cannot displace a newer picture.
            quads_ask(picture);
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(delay * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
                const double ready = CACurrentMediaTime();
                if (current_frame(now) && ready < target - (target - now) / 8)
                    offer_frame(alpha, 0, now, target, began + (ready - arrived), timing.retry);
            });
            return;
        }
    }
    offer_frame(alpha, until, now, target, began, timing.retry);
#else
    send_frame(alpha, until, target, began);
#endif
}

#ifdef REND_PREVIEW
#include "pixel_control.h"
// Runs after a refresh, so no tick or draw is halfway through.
static void reload(void) {
    if (closed) return;
#ifdef REND_QUADS
    const bool drawn = packets; // Since the last game took over.
#else
    const bool drawn = true;
#endif
    const uint32_t access = persistent ? LIVE : demo ? DEMO : watching ? REPLAY : SEEDED;
    const PreviewSession session = {
        .run = run, .history = history, .previous = previous, .output = out, .wall = wall,
        .art = &art, .art_words = &art_words,
        .words = WORDS, .world = WORLD, .history_words = HISTORY, .wall_words = WALL, .pixels = PIXELS,
        .seed = seed, .profile = recording.profile, .version = recording.version, .access = access,
    };
    if (preview_refresh(&session)) {
#if defined(REND_PIECES) || defined(REND_LIBRARY)
        char error[512];
#endif
#ifdef REND_PIECES
        if (!pieces_exchange(error)) die(@(error));
#endif
#ifdef REND_LIBRARY
        if (!named_exchange(error)) die(@(error));
#endif
        pixel_audio_start(art, art_words);
#ifdef REND_QUADS
        packets = NULL; // The list on screen names places that the new game has not filled.
#endif
        recording.failed = true; // It would mix two sets of rules.
#ifdef REND_TYPING
        typing_open(); // The new rules make their own.
        typing_read();
#endif
        dirty = true;
        buttons_shown = 0;
        last = 0; // Loading does not count as play.
    } else if (drawn && preview_asked()) {
        static uint32_t pixels[PIXELS];
        if (read_front(pixels)) preview_answer(&session, pixels);
    }
}
#endif

#ifdef REND_QUADS
// Visibility can change several times while old submissions are completing.
// Each delay belongs to one uninterrupted period with the window hidden.
static uint64_t visibility_epoch;
static void trim_hidden(uint64_t epoch, unsigned retries) {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_MSEC * 300), dispatch_get_main_queue(), ^{
        if (closed || visibility_epoch != epoch || !display_link.paused) return;
        if (quads_trim(true, CACurrentMediaTime())) {
            picture.device = nil; // Return spare drawables and keep the front image.
        } else if (retries) {
            trim_hidden(epoch, retries - 1);
        }
    });
}
#endif

static void set_visible(bool visible) {
    display_link.paused = !visible;
    pixel_audio_set_paused(!visible);
    last = 0;
#ifdef REND_QUADS
    dirty = true; // What was drawn while hidden never reached the screen.
    ++visibility_epoch;
    if (visible) {
        if (!picture.device) picture.device = quads_card();
    } else {
        trim_hidden(visibility_epoch, 3);
    }
#endif
#if TAPE_QUEUE
    if (visible) report_rest(); // Otherwise once the focus is gone.
#endif
    if (visible) return;
#ifdef REND_QA
    qa_hidden();
#endif
    lose_focus();
    pointer_left();
    show_buttons(); // No refresh will come to hide them.
    trim_surfaces(1);
    busy = 0;
}

// Hiding the application or minimizing its window can leave the reported
// occlusion unchanged. Each signal can stop playback. All must clear to resume.
static void update_visibility(void) {
    if (closed || !display_link) return;
    const bool hidden = NSApp.hidden || window.miniaturized ||
        !(window.occlusionState & NSWindowOcclusionStateVisible);
    if (hidden != (bool)display_link.paused) set_visible(!hidden);
}

// AppKit may report a restore before the window's occlusion state catches
// up. Recheck once if still suspended. A second hide must keep it suspended.
static void restored(void) {
    update_visibility();
    if (closed || !display_link.paused) return;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_MSEC * 150), dispatch_get_main_queue(), ^{
        update_visibility();
    });
}

// Input

#if defined REND_SHIFT || defined REND_SAVER
#define SHORTCUT_KEYS (NSEventModifierFlagCommand | NSEventModifierFlagControl | NSEventModifierFlagOption)
#endif
#ifdef REND_SHIFT
enum { SHIFT_PLAYS = 1 };
// AppKit has no key events for Shift, only flags with a bit for each side, from IOLLEvent.h. A keyboard without those
// bits still says which key changed, so that one went the other way. A press needs its own event, so a key held since
// before a shortcut stays released. As in a page, a Shift in a shortcut is no press.
static void shift_keys(unsigned short changed, NSEventModifierFlags all) {
    static const struct { unsigned short code; NSEventModifierFlags bit; } sides[] = {{kVK_Shift, 2}, {kVK_RightShift, 4}};
    for (unsigned i = 0; i < 2; i++) {
        const unsigned short code = sides[i].code;
        if (!(all & NSEventModifierFlagShift)) shift_down[i] = false;
        else if (all & 6) shift_down[i] = (all & sides[i].bit) != 0;
        else if (code == changed) shift_down[i] = !shift_down[i];
        if (!shift_down[i]) {
            key_held[code] = 0;
#ifdef REND_KEYBOARD
            apart_held[code] = 0;
#endif
        } else if (code == changed && !key_held[code] && !APART_HELD(code) && !(all & SHORTCUT_KEYS) && !demo && !watching) {
#ifdef REND_TYPED_PRACTICE
            if (at_loss) continue;
#endif
            key_held[code] = key_masks[code];
            // The second Shift on a bit holds it on. As a new press it would let go of a chord for a tick.
            pace[TAPS] |= key_masks[code] & ~key_held[sides[1 - i].code];
#ifdef REND_KEYBOARD
            board_press(code, apart_held[sides[1 - i].code]);
#endif
        }
    }
}
#else
enum { SHIFT_PLAYS = 0 };
#endif

@implementation Stage
- (BOOL)isOpaque { return YES; }
- (BOOL)acceptsFirstResponder { return YES; }

- (void)fit {
    NSSize size = [self convertSizeToBacking:self.bounds.size];
#ifdef REND_QUADS
    const uint32_t across = (uint32_t)MAX(1, size.width), down = (uint32_t)MAX(1, size.height);
    uint32_t place[4];
    quads_fit(across, down, stage_width, stage_height, place);
    viewport = [self convertRectFromBacking:NSMakeRect(place[0], down - place[1] - place[3], place[2], place[3])];
    // The black parent already draws the bars. Keep them out of the Metal surfaces.
    picture.frame = viewport;
    picture.drawableSize = CGSizeMake(place[2], place[3]);
    dirty = true;
#else
    CGFloat scale = MIN(size.width / WIDTH, size.height / HEIGHT);
    CGFloat w = MAX(1, round(WIDTH * scale)), h = MAX(1, round(HEIGHT * scale));
    // Whole backing pixels, so the edges stay sharp.
    viewport = [self convertRectFromBacking:NSMakeRect(floor((size.width - w) / 2), floor((size.height - h) / 2), w, h)];
    picture.frame = viewport;
#endif
    buttons.frame = NSMakeRect(0, NSMaxY(self.bounds) - BUTTONS_HEIGHT, BUTTONS_WIDTH, BUTTONS_HEIGHT);
#ifdef REND_TYPED_PRACTICE
    const CGFloat span = MIN(NSWidth(self.bounds), 480);
    hint.frame = NSMakeRect(floor((NSWidth(self.bounds) - span) / 2), 8, span, 18);
    hint.contentsScale = MAX(1, self.window.backingScaleFactor);
#endif
#ifdef REND_TYPING
    typing_fit();
#endif
}
- (void)setFrameSize:(NSSize)size { [super setFrameSize:size]; [self fit]; hands_changed(); }
- (void)viewDidChangeBackingProperties { [super viewDidChangeBackingProperties]; [self fit]; hands_changed(); }

// The game pixel under an event. In the bars it lies outside the picture.
- (NSPoint)spot:(NSEvent *)event {
    const NSPoint p = [self convertPoint:event.locationInWindow fromView:nil];
    return NSMakePoint(floor((p.x - NSMinX(viewport)) * stage_width / NSWidth(viewport)),
                       floor((NSMaxY(viewport) - p.y) * stage_height / NSHeight(viewport))); // AppKit starts at the bottom.
}

// Follows the real pointer over the window's buttons and leaves the game's alone. Returns false in the bars.
- (bool)hover:(NSEvent *)event {
    const NSPoint at = [self spot:event], p = [self convertPoint:event.locationInWindow fromView:nil];
    in_picture = at.x >= 0 && at.x < stage_width && at.y >= 0 && at.y < stage_height;
    if (in_picture) {
        cursor_x = (uint32_t)at.x;
        cursor_y = (uint32_t)at.y;
    }
    stirred = CACurrentMediaTime();
    in_view = NSMouseInRect(p, self.bounds, self.flipped);
    if (in_view) {
        view_x = (uint32_t)p.x;
        view_y = (uint32_t)(NSMaxY(self.bounds) - p.y);
    }
    if (over_picture() != hovered) dirty = true;
    (void)over_buttons(); // A quick visit elsewhere counts, even between two refreshes.
    return in_picture;
}

#if REND_AWAY
// Where the mouse is for a game that hears of it leaving, by the rules of a page. The window's own buttons lie over the picture, so
// nothing points at it there. Returns whether the mouse is on the picture.
static bool mouse_at(bool inside, double x, double y) {
    const uint32_t over = over_buttons();
    const bool seen = inside && (!over || over == NEAR_BUTTONS);
    if (seen || mouse_held) {
        const uint32_t px = (uint32_t)MIN(MAX(x, 0.0), stage_width - 1.0), py = (uint32_t)MIN(MAX(y, 0.0), stage_height - 1.0);
        if (px != pointer_x || py != pointer_y || (seen && !pointed)) pace[TAPS] |= REND_POINT;
        pointer_x = px;
        pointer_y = py;
    }
    return pointed = seen;
}
#endif

// Moves the game's pointer too. In the bars only a held button keeps aiming, at the edge.
- (bool)point:(NSEvent *)event {
    const bool inside = [self hover:event];
    const NSPoint at = [self spot:event];
#if REND_AWAY
    return mouse_at(inside, at.x, at.y);
#else
    const double x = at.x, y = at.y;
    const bool moved = x != pointer_x || y != pointer_y;
    if (inside || mouse_held) {
        pointer_x = (uint32_t)MIN(MAX(x, 0.0), stage_width - 1.0);
        pointer_y = (uint32_t)MIN(MAX(y, 0.0), stage_height - 1.0);
    }
    if (inside && (moved || event.type == NSEventTypeLeftMouseDown)) pace[TAPS] |= REND_POINT;
    return inside;
#endif
}

// The click that activates the window never gets here, so it cannot act in the game.
- (void)mouseDown:(NSEvent *)event {
    const bool spectating = demo || watching;
    const bool inside = spectating ? [self hover:event] : [self point:event];
    const uint32_t hit = under_pointer();
    if (guarded) fought = CACurrentMediaTime(); // Still clicking.
    armed = hit == MOVE_WINDOW ? 0 : hit;
    if (armed) return; // It acts on release, if the pointer is still there.
    if (spectating && hit != MOVE_WINDOW) {
        take_over(false);
    } else if (!inside || hit == MOVE_WINDOW || (!SHIFT_PLAYS && (event.modifierFlags & NSEventModifierFlagShift))) {
        // The bars, a strip the game leaves free and Shift, unless the game has it, move the window.
        if (!fullscreen) [window performWindowDragWithEvent:event];
        pointed = false; // The release may never come here.
    } else {
#ifdef REND_TYPED_PRACTICE
        if (at_loss) return;
#endif
        mouse_held = true;
        pace[TAPS] |= REND_PRIMARY | (REND_AWAY ? REND_POINT : 0);
    }
}
- (void)mouseUp:(NSEvent *)event {
    const uint32_t button = armed;
    mouse_held = false;
    armed = 0;
    if (REND_AWAY && !demo && !watching) [self point:event]; // It can be let go where no drag was heard of.
    if (!button) return;
    [self hover:event];
    if (under_pointer() == button) press_window_button(button);
}
- (void)mouseExited:(NSEvent *)event { (void)event; pointer_left(); }
- (void)rightMouseDown:(NSEvent *)event { if ([self point:event]) pace[TAPS] |= REND_SECONDARY; }
- (void)mouseMoved:(NSEvent *)event {
#ifdef REND_PREVIEW
    // Tracking areas can still send a hover to a click-through test preview.
    if (window.ignoresMouseEvents) return;
#endif
    [self point:event];
}
- (void)mouseDragged:(NSEvent *)event { [self point:event]; }
- (void)rightMouseDragged:(NSEvent *)event { [self point:event]; }

#ifdef TAPE_WHEEL
- (void)scrollWheel:(NSEvent *)event {
    const double points = event.hasPreciseScrollingDeltas ? 1 : WHEEL_LINE;
    hands_turn(event.modifierFlags & NSEventModifierFlagControl, [self spot:event], -event.scrollingDeltaX * points, -event.scrollingDeltaY * points);
}
// A page in Chromium hears of two fingers on a trackpad with the same numbers.
- (void)magnifyWithEvent:(NSEvent *)event {
    if (event.magnification > -1) hands_turn(true, [self spot:event], 0, -100 * log1p(event.magnification));
}
#endif
#ifdef TAPE_FINGERS
- (void)touch:(NSEvent *)event phase:(NSTouchPhase)phase as:(uint32_t)what {
    for (NSTouch *touch in [event touchesMatchingPhase:phase inView:self])
        hands_touch(touch.identity, what, touch.normalizedPosition, event.modifierFlags & NSEventModifierFlagOption);
}
- (void)touchesBeganWithEvent:(NSEvent *)event { [self touch:event phase:NSTouchPhaseBegan as:LANDS]; }
- (void)touchesMovedWithEvent:(NSEvent *)event { [self touch:event phase:NSTouchPhaseMoved as:MOVES]; }
- (void)touchesEndedWithEvent:(NSEvent *)event { [self touch:event phase:NSTouchPhaseEnded as:LIFTS]; }
- (void)touchesCancelledWithEvent:(NSEvent *)event { [self touch:event phase:NSTouchPhaseCancelled as:VANISHES]; }
#endif

- (void)keyDown:(NSEvent *)event { // Never passed on, because an unhandled key beeps.
    const unsigned short code = event.keyCode;
    if (event.ARepeat || code >= HARDWARE_KEYS || (event.modifierFlags & NSEventModifierFlagCommand)) return;
    const uint32_t mask = key_masks[code] | APART(code); // Whether the game has this key. Each has one word.
#ifndef REND_SAVER
#ifdef SHORTCUT_KEYS
    if (code == kVK_ANSI_V && !(event.modifierFlags & SHORTCUT_KEYS)) { save_replay(); return; } // A paste saves nothing.
#else
    if (code == kVK_ANSI_V) { save_replay(); return; }
#endif
#endif
#ifdef REND_KEYBOARD
    // A key of the keyboard takes over and counts, as in a page.
    if ((demo || watching) && APART(code)) {
#ifdef SHORTCUT_KEYS
        if (event.modifierFlags & SHORTCUT_KEYS) return;
#endif
        take_over(false);
        board_press(code, 0);
        return;
    }
#endif
    if (demo || watching) {
        if (code == kVK_Escape || (mask && mask == REND_CONFIRM)) take_over(code == kVK_Escape);
        return;
    }
#ifdef REND_TYPED_PRACTICE
    if (practice && (!mask || (event.modifierFlags & NSEventModifierFlagOption))) {
        if (code == kVK_ANSI_R) { practice_start(); return; }
        if (code == kVK_ANSI_LeftBracket) { practice_seek(PRACTICE_REWIND); return; }
        if (code == kVK_ANSI_RightBracket) { practice_seek(PRACTICE_FORWARD); return; }
        if (code == kVK_Escape) {
            if (!at_loss) practice_cancel();
            return;
        }
    }
#endif
    // On the title screen, Escape has nothing to leave except full screen.
    if ((code == kVK_ANSI_F && !mask) || (code == kVK_Escape && fullscreen && (flags & HOME))) {
        toggle_fullscreen();
        return;
    }
#ifdef REND_TYPED_PRACTICE
    if (at_loss) return;
#endif
#ifdef SHORTCUT_KEYS
    if (event.modifierFlags & SHORTCUT_KEYS) return;
#endif
#ifdef REND_TYPING
    if (code == kVK_Tab && !mask) {
        line_next(nil, event.modifierFlags & NSEventModifierFlagShift);
        return;
    }
#endif
#ifdef REND_KEYBOARD
    if (APART(code)) { board_press(code, 0); return; }
#endif
    key_held[code] = mask;
    pace[TAPS] |= mask;
}
- (void)keyUp:(NSEvent *)event {
    if (event.keyCode < HARDWARE_KEYS) key_held[event.keyCode] = 0;
#ifdef REND_KEYBOARD
    if (event.keyCode < HARDWARE_KEYS) apart_held[event.keyCode] = 0;
#endif
}
- (void)flagsChanged:(NSEvent *)event { // AppKit drops key-ups while Command is down.
    if (event.modifierFlags & NSEventModifierFlagCommand) release_inputs(false);
#ifdef REND_SHIFT
    shift_keys(event.keyCode, event.modifierFlags);
#endif
}
@end

// Window

// Without a frame, AppKit normally declines keyboard focus and looks for title-bar buttons.
@implementation PixelWindow
- (BOOL)canBecomeKeyWindow { return YES; }
- (BOOL)canBecomeMainWindow { return YES; }
- (void)performClose:(id)sender { (void)sender; [self close]; }
- (void)toggleFullScreen:(id)sender { (void)sender; toggle_fullscreen(); }
#ifdef REND_SAVER
- (void)saveReplay:(id)sender { (void)sender; save_replay(); }
#endif
- (BOOL)validateMenuItem:(NSMenuItem *)item {
    if (item.action == @selector(performClose:)) return YES;
#ifdef REND_TYPING
    if (item.action == @selector(undo:) || item.action == @selector(redo:)) return [super validateMenuItem:item];
#endif
    return !self.miniaturized && !(fullscreen && item.action == @selector(miniaturize:));
}
@end

static void open_menus(void) {
    NSMenu *bar = [NSMenu new], *app = [NSMenu new], *view = [[NSMenu alloc] initWithTitle:@"Window"];
    [bar addItemWithTitle:@REND_TITLE action:nil keyEquivalent:@""].submenu = app;
#ifdef REND_SAVER
    NSMenu *file = [[NSMenu alloc] initWithTitle:@"File"]; // V belongs to the game.
    [bar addItemWithTitle:@"File" action:nil keyEquivalent:@""].submenu = file;
    [file addItemWithTitle:@"Save Replay…" action:@selector(saveReplay:) keyEquivalent:@"s"].target = window;
#endif
#ifdef REND_TYPING
    typing_menu(bar);
#endif
    [bar addItemWithTitle:@"Window" action:nil keyEquivalent:@""].submenu = view;
    [app addItemWithTitle:@"Quit " REND_TITLE action:@selector(terminate:) keyEquivalent:@"q"];
    [view addItemWithTitle:@"Full Screen" action:@selector(toggleFullScreen:) keyEquivalent:@"f"]
        .keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagControl;
    [view addItemWithTitle:@"Minimize" action:@selector(miniaturize:) keyEquivalent:@"m"];
    [view addItemWithTitle:@"Close" action:@selector(performClose:) keyEquivalent:@"w"];
    for (NSMenuItem *item in view.itemArray) item.target = window;
    NSApp.mainMenu = bar;
}

static void open_window(void) {
    NSWindow.allowsAutomaticWindowTabbing = NO; // Also keeps tab commands out of the menus.
    NSRect content = NSMakeRect(0, 0, WIDTH, HEIGHT);
#ifdef TAPE_SCREEN
    content.size = NSMakeSize(WIDTH * plan.pixel, HEIGHT * plan.pixel);
    NSScreen *screen = NSScreen.mainScreen; // Any shape will do, so a small display gets a smaller one.
    if (screen) content.size = NSMakeSize(MIN(NSWidth(content), NSWidth(screen.visibleFrame)), MIN(NSHeight(content), NSHeight(screen.visibleFrame)));
#endif
    const NSWindowStyleMask style = NSWindowStyleMaskBorderless | NSWindowStyleMaskClosable |
                                    NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable;
    window = [[PixelWindow alloc] initWithContentRect:content styleMask:style
                                             backing:NSBackingStoreBuffered defer:NO];
    window.releasedWhenClosed = NO; // ARC owns it.
    window.restorable = NO;
    window.title = @REND_DISPLAY;
#ifdef TAPE_SCREEN
    window.contentMinSize = NSMakeSize(plan.min_w * plan.pixel / 2, plan.min_h * plan.pixel / 2);
#else
    window.contentAspectRatio = content.size;
    window.contentMinSize = NSMakeSize(WIDTH / 2, HEIGHT / 2);
#endif
    window.backgroundColor = NSColor.blackColor;
    window.colorSpace = NSColorSpace.sRGBColorSpace;

    CALayer *bars = [CALayer layer];
    bars.backgroundColor = CGColorGetConstantColor(kCGColorBlack);
    bars.opaque = YES;
#ifdef REND_QUADS
    picture = [CAMetalLayer layer];
    picture.device = quads_card();
    picture.pixelFormat = MTLPixelFormatBGRA8Unorm;
    picture.maximumDrawableCount = 2; // At the size of a display each has about 24 MiB.
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    picture.colorspace = space; // A wide display would oversaturate untagged colors.
    CGColorSpaceRelease(space);
#else
    picture = [CALayer layer];
#endif
    picture.opaque = YES;
    picture.actions = @{@"contents": NSNull.null, @"bounds": NSNull.null, @"position": NSNull.null}; // No fades.
    [bars addSublayer:picture];
    buttons = [CALayer layer];
    buttons.opacity = 0;
    buttons.actions = @{@"contents": NSNull.null, @"contentsScale": NSNull.null, @"bounds": NSNull.null,
                        @"position": NSNull.null}; // Only the opacity fades.
    [bars addSublayer:buttons];
#ifdef REND_TYPED_PRACTICE
    hint = [CATextLayer layer];
    hint.opacity = 0;
    hint.fontSize = 11;
    hint.alignmentMode = kCAAlignmentCenter;
    hint.truncationMode = kCATruncationEnd;
    hint.cornerRadius = 4;
    hint.foregroundColor = CGColorGetConstantColor(kCGColorWhite);
    hint.backgroundColor = [NSColor colorWithWhite:0 alpha:0.6].CGColor;
    hint.actions = @{@"contents": NSNull.null, @"contentsScale": NSNull.null, @"bounds": NSNull.null,
                     @"position": NSNull.null};
    [bars addSublayer:hint];
#endif
    stage = [[Stage alloc] initWithFrame:content];
#ifdef TAPE_FINGERS
    stage.allowedTouchTypes = NSTouchTypeMaskIndirect;
#endif
    // Set in this order, the view hosts our layer and AppKit makes no bitmap for it.
    stage.layer = bars;
    stage.wantsLayer = YES;
    const NSTrackingAreaOptions tracking =
        NSTrackingMouseMoved | NSTrackingMouseEnteredAndExited | NSTrackingActiveInKeyWindow | NSTrackingInVisibleRect;
    [stage addTrackingArea:[[NSTrackingArea alloc] initWithRect:NSZeroRect options:tracking owner:stage userInfo:nil]];
#ifdef REND_TYPING
    window.contentView = typing_views(content);
#else
    window.contentView = stage;
#endif
    [stage fit]; // The view has no display scale until it joins the window.
    [window makeFirstResponder:stage];
    [window center];
    window.delegate = host;

    display_link = [stage displayLinkWithTarget:host selector:@selector(displayRefreshed:)];
    // Common modes keep the game moving while AppKit tracks a resize.
    [display_link addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];
}

static void load_art(void) {
#if REND_ART
    NSString *path = [NSBundle.mainBundle pathForResource:@"game" ofType:@"rpk"];
    NSData *packed = path ? [NSData dataWithContentsOfFile:path options:NSDataReadingMappedIfSafe error:nil] : nil;
    uint32_t bytes = 0;
    if (packed.length <= sizeof bytes) die(@"game.rpk is missing or truncated");
    [packed getBytes:&bytes length:sizeof bytes];
    if (bytes % sizeof *art || !bytes || bytes > ART_LIMIT)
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
#endif
    must("rend_prepare", rend_prepare(art, art_words, wall, WALL));
#ifdef REND_PACKED
    char error[512];
    if (!packet_prepare(art, art_words, REND_WIDTH, REND_HEIGHT, error)) die(@(error));
#endif
#ifdef REND_PIECES
    if (!pieces_open(run, error)) die(@(error));
#endif
#ifdef REND_LIBRARY
    if (!named_open(run, error)) die(@(error));
#endif
}

static void load_profile(void) {
    if (!persistent) return;
#ifdef TAPE_BAG
    bool recovered = false;
    const char *problem = bag_load(opening, &opening_words, &recovered);
    if (problem) die(@(problem));
    if (recovered) bag_tell(@"One of the last two saves is damaged.",
                            @"The game goes on from the other, so the latest progress may be missing.");
#else
    const NSInteger saved = [preferences integerForKey:save_key];
    if (saved > 0 && saved <= UINT32_MAX) profile = (uint32_t)saved; // Blood checks the rest.
#endif
}

#if defined(REND_QA) || defined(REND_PREVIEW)
// An occluded window stops the display link. Keep the test window visible
// without taking the keyboard, pointer or focus from another application.
static void show_test_window(void) {
    window.ignoresMouseEvents = YES;
#ifdef REND_QA
    // Opt in on a Mac used for measurements across Spaces. Occlusion still pauses the display link.
    const char *spaces = getenv("REND_QA_ALL_SPACES");
    if (spaces && !strcmp(spaces, "1")) {
        window.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces |
            NSWindowCollectionBehaviorFullScreenAuxiliary | NSWindowCollectionBehaviorIgnoresCycle;
    }
#endif
    window.level = NSFloatingWindowLevel;
    [window orderFrontRegardless];
}
#endif

#if defined REND_PREVIEW && defined REND_ROOM
// ./rend dev GAME --players N says where this window belongs among those of the other players. An edit there closes this app and
// opens another, which comes back to where the window was. Returns whether it did.
static bool place_window(void) {
    const char *home = getenv("REND_PREVIEW"), *first = getenv("REND_PLACE");
    if (!home || !first) return false;
    NSString *file = [@(home) stringByAppendingPathComponent:@"place"];
    NSRect at = NSRectFromString([NSString stringWithContentsOfFile:file encoding:NSUTF8StringEncoding error:NULL] ?: @"");
    const bool back = !NSIsEmptyRect(at);
    const NSRect room = (window.screen ?: NSScreen.mainScreen).visibleFrame;
    double left, top, width, height;
    if (!back && sscanf(first, "%lf %lf %lf %lf", &left, &top, &width, &height) == 4) {
        const double each = MIN(width / WIDTH, height / HEIGHT);
        at = NSMakeRect(NSMinX(room) + left, NSMaxY(room) - top - HEIGHT * each, WIDTH * each, HEIGHT * each);
    }
    if (!NSIsEmptyRect(at)) [window setFrame:at display:NO];
    void (^keep)(NSNotification *) = ^(NSNotification *note) {
        (void)note;
        if (!fullscreen) [NSStringFromRect(window.frame) writeToFile:file atomically:YES encoding:NSUTF8StringEncoding error:NULL];
    };
    for (NSNotificationName name in @[NSWindowDidMoveNotification, NSWindowDidResizeNotification])
        [NSNotificationCenter.defaultCenter addObserverForName:name object:window queue:nil usingBlock:keep];
    keep(nil);
    return back;
}
#endif

@implementation Host
- (void)displayRefreshed:(CADisplayLink *)sender {
    refresh(sender.timestamp, sender.targetTimestamp);
#ifdef REND_PREVIEW
    reload();
#endif
#ifdef REND_TYPING
    typing_show();
#endif
}

- (void)applicationDidFinishLaunching:(NSNotification *)note {
    (void)note;
    @autoreleasepool { load_art(); }
#ifdef REND_QA
    qa_start();
#elif defined REND_TRIAL
    trial_start();
#endif
    load_profile();
    open_window();
    open_menus();
#if defined REND_PREVIEW && defined REND_ROOM
    const bool back = place_window();
#endif
#ifdef REND_PREVIEW
    preview_paused = getenv("REND_PAUSED") && !strcmp(getenv("REND_PAUSED"), "1");
#endif
#ifdef REND_ROOM
    room_start();
#endif
    reset_game();
    if (rematch) {
#ifdef REND_TYPED_PRACTICE
        practice_open();
#else
        while (watching) tick();
        if (!(flags & REMATCH)) die(@"The game offers no practice at the end of this replay.");
#endif
        rematch = false;
    }
    pixel_audio_start(art, art_words);
    const CFTimeInterval now = CACurrentMediaTime();
    refresh(now, now + 1.0 / TICK_RATE); // The window opens on the game, not on black.
#ifdef REND_TYPING
    typing_show();
#endif
#ifdef REND_PREVIEW
    preview_listen();
#endif
#ifdef REND_QA
    show_test_window();
#else
#ifdef REND_PREVIEW
    const char *test = getenv("REND_PREVIEW_QA");
    if (test && !strcmp(test, "1")) {
        show_test_window();
        return;
    }
#endif
#ifdef REND_TRIAL
    if (trial_show()) return;
#endif
#if defined REND_PREVIEW && defined REND_ROOM
    if (back) { // Whoever edits goes on typing where they are.
        [window orderFrontRegardless];
        return;
    }
#endif
    [window makeKeyAndOrderFront:nil];
    if (NSApp.hidden) update_visibility(); // A hidden launch may send no occlusion change.
    else [NSApp activateIgnoringOtherApps:YES]; // Started from a terminal, it opens behind otherwise.
#endif
}

- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)app { (void)app; return YES; }
- (BOOL)applicationSupportsSecureRestorableState:(NSApplication *)app { (void)app; return YES; }
- (void)applicationWillTerminate:(NSNotification *)note {
    (void)note;
    closed = true;
    [display_link invalidate];
#ifdef REND_PREVIEW
    if (control_source) dispatch_source_cancel(control_source);
#endif
    pixel_audio_stop();
#ifdef TAPE_BAG
    bag_leave();
#endif
#ifdef REND_PIECES
    pieces_close();
#endif
#ifdef REND_LIBRARY
    named_close();
#endif
#ifdef REND_PACKED
    packet_close();
#endif
    tape_clear(&recording);
    tape_clear(&replay);
}
- (void)applicationDidChangeScreenParameters:(NSNotification *)note {
    (void)note;
    NSScreen *screen = window.screen ?: NSScreen.mainScreen;
    if (fullscreen && screen) [window setFrame:screen.frame display:YES];
    set_pace();
}

#ifdef REND_TYPING
- (void)windowDidResignKey:(NSNotification *)note { (void)note; typing_leave(true); lose_focus(); pointer_left(); }
- (void)windowDidBecomeKey:(NSNotification *)note { (void)note; typing_leave(false); }
- (id)windowWillReturnFieldEditor:(NSWindow *)sender toObject:(id)client {
    (void)sender;
    return [client isKindOfClass:Line.class] ? editor : nil;
}
#else
- (void)windowDidResignKey:(NSNotification *)note { (void)note; lose_focus(); pointer_left(); }
#endif
- (void)windowDidChangeScreen:(NSNotification *)note { (void)note; set_pace(); }
- (void)applicationDidHide:(NSNotification *)note { (void)note; update_visibility(); }
- (void)applicationDidUnhide:(NSNotification *)note { (void)note; restored(); }
- (void)windowDidMiniaturize:(NSNotification *)note { (void)note; update_visibility(); }
- (void)windowDidDeminiaturize:(NSNotification *)note { (void)note; restored(); }
- (void)windowDidChangeOcclusionState:(NSNotification *)note { (void)note; update_visibility(); }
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
#ifdef REND_TYPED_PRACTICE
                replay_bytes = file.length;
#endif
            }
            seed = replay.seed;
            profile = replay.profile;
            watching = true;
#ifdef REND_TYPED_PRACTICE
            practice = rematch;
        } else if (!strcmp(argv[i], "--at")) {
            if (!practice || ++i >= argc || argv[i][0] < '0' || argv[i][0] > '9') return false;
            char *end;
            const unsigned long long value = strtoull(argv[i], &end, 10);
            if (*end || value >= replay.length) return false;
            practice_at = (uint32_t)value;
#endif
        } else if (REND_DEMO && !strcmp(argv[i], "--demo")) {
            if (watching) return false;
            demo = true;
        } else if (!strcmp(argv[i], "--seed")) {
            if (watching || ++i >= argc || argv[i][0] < '0' || argv[i][0] > '9') return false;
            char *end;
            const unsigned long long value = strtoull(argv[i], &end, 10);
            if (*end || value > UINT32_MAX) return false;
            seed = (uint32_t)value;
            fixed_seed = true;
#ifdef REND_ROOM
        } else if (!strcmp(argv[i], "--room")) {
            if (++i >= argc || !room_named(argv[i])) return false;
#endif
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
#ifdef REND_ROOM
            fprintf(stderr, "%s: --room takes the address of a door, with https:// or, on this computer, http://\n", REND_NAME);
#endif
            fprintf(stderr, "%s: expected a valid --replay or --rematch file or %s[--seed 0..4294967295]\n",
                    REND_NAME, REND_DEMO ? "[--demo] " : "");
            return 2;
        }
        [NSUserDefaults.standardUserDefaults registerDefaults:@{@"NSTreatUnknownArgumentsAsOpen": @NO}];
#ifdef REND_QA
        // A test can crash on purpose. The next one would then wait until somebody answers whether to open the windows again.
        [NSUserDefaults.standardUserDefaults registerDefaults:@{@"ApplePersistenceIgnoreState": @YES}];
#endif
        [NSApplication sharedApplication];
#ifdef REND_QUADS
        quads_start();
#endif
        host = [Host new];
        NSApp.delegate = host;
        [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular]; // Also outside an app bundle.
        [NSApp run];
    }
    return 0;
}
