// The macOS window for the siege: display, clock and input. Blood owns the game, its controls and every
// pixel. The compositor scales one fixed stage, so nothing here is window sized. Main thread only,
// except for the grand siege's worker, which does nothing but call Blood to fill pixels.
// Define SIEGE_PROOF for the developer build, which also accepts --proof FOLDER.
#import <Cocoa/Cocoa.h>
#import <Carbon/Carbon.h> // Virtual key constants only.
#import <IOSurface/IOSurface.h>
#import <QuartzCore/QuartzCore.h>
#import <QuartzCore/CADisplayLink.h>
#ifdef SIEGE_GRAND
#include <malloc/malloc.h>
#include <pthread.h>
#include <sys/mman.h>
#include <unistd.h>
#endif
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <zlib.h>
#include "siege.h" // Generated from the Blood exports with --rt-prefix game.
#ifdef SIEGE_PROOF
#include <libproc.h>
#include <sys/resource.h>
#include <time.h>
#include <unistd.h>
#endif

_Static_assert(__BYTE_ORDER__ == __ORDER_LITTLE_ENDIAN__, "the atlas and pixels are little endian");

enum {
    WIDTH = 1536, HEIGHT = 864, PIXELS = WIDTH * HEIGHT, PITCH = WIDTH * 4,
#ifdef SIEGE_GRAND
    STATE_WORDS = 301056, SURFACES = 3,
#elif defined SIEGE_LEGION
    STATE_WORDS = 32768, SURFACES = 5,
#else
    STATE_WORDS = 16384, SURFACES = 5,
#endif
    ART_LIMIT = 512 * 1024, CACHE_WORDS = 11 * STATE_WORDS, FIRST_SEED = 1234,
    TICK = 2, RESULT = 3, MODE = 20, SELECTED = 21, // State words the host reads. It writes none.
    PLAYING = 1,
    TICK_RATE = 60, MAX_TICKS = 5, // The most a late refresh catches up on.
    FIRST_RESUBMIT = 4, RESUBMIT_INTERVAL = 16 // The last two count busy refreshes in a row.
};
enum { CLICK, BEGIN_OR_PAUSE = 4, RESTART, PAUSE, STEP, AUTOPILOT, REWIND, ZOOM, WEST, EAST, NORTH, SOUTH, DEMO, HUD, TRACK, LIGHT }; // 1 to 3 select a power.

typedef struct { uint32_t x, y; } Spot; // Stage pixels from the top left, or UINT32_MAX twice for none.

@interface Stage : NSView
- (void)fit;
@end

@interface Host : NSObject <NSApplicationDelegate, NSWindowDelegate>
@end

static Host *host; // AppKit's delegate references are weak.
static NSWindow *window;
static Stage *stage;
#ifdef SIEGE_GRAND
static NSEvent *title_press; // A press on the score can become a window drag or a click.
static const NSRect score = {{630, 0}, {276, 100}}; // In stage pixels, between the map and Zoom.
#endif
static CALayer *picture; // Covers the viewport. The black layer behind it shows as bars.
static CADisplayLink *display_link;
static IOSurfaceRef surfaces[SURFACES]; // Most recently shown first.
static unsigned surface_count, busy, spare_frames;
static bool saw_second_in_use; // Has the compositor acquired surfaces[1] since its last submission?
static NSTimer *trim_timer;

static uint32_t state[STATE_WORDS];
#ifdef SIEGE_GRAND
// Eleven complete snapshots would occupy another 12.63 MiB. Keep them
// in an anonymous file, mapped only during a seek. A failed write simply
// drops the acceleration. Blood can always restore from seed and orders.
static FILE *snapshots;
static uint32_t no_cache;
static CFTimeInterval deadline;
// One worker draws the lower half of a close view. Main owns these while it is parked. The worker
// owns them from band_go until band_done. Null pixels tell it to leave.
enum { HALF_PIXELS = PIXELS / 2, BAND_STACK = 256 * 1024 };
_Static_assert(HEIGHT % 2 == 0, "each half must be whole rows");
static pthread_t band_thread;
static dispatch_semaphore_t band_go, band_done;
static bool band_ready; // Main only.
static uint32_t *band_pixels;
static uint32_t band_half, band_layer, band_status;
static char band_trap[160]; // Copied on the worker, since Blood's trap state may be per thread.
#else
static uint32_t history[CACHE_WORDS];
#endif
static uint32_t *art;
static uint32_t art_words;
static uint32_t seed = FIRST_SEED;
static uint32_t tape[3 + 2 * 45]; // Version, seed, last tick, then pairs of packed orders.
static size_t tape_words;
static Spot aim = {UINT32_MAX, UINT32_MAX};
static bool dirty, closed, covered, smooth, halfway, demo;
static CFTimeInterval last; // The refresh the battle has reached, or 0 while its clock is stopped.
static double backlog;      // Ticks owed.

#ifdef SIEGE_PROOF
enum { NONE, PLAY, DRAW, COMMIT, INTERVAL, WORK, STAGES };
static NSString *proof; // Nil in normal play.
static bool full_battle, realtime;
static unsigned early_reuse, allocations;
#ifdef SIEGE_GRAND
static unsigned banded_frames;
// A failed attempt has no draw or commit sample. Count those waits too.
static struct {
    unsigned attempts, longest_streak, past_target;
    uint64_t total, abandoned, longest;
} pressure;
// Time left at entry to a display callback. The display link can give
// the game much less than the nominal interval, even with no buffer wait.
typedef struct { unsigned on_time, late, busy; } Arrivals;
static Arrivals past, short_lead, normal_lead, *arrival;
static bool control_test;
#endif
static uint64_t started_at, first_picture;
static void lap(int step);
static void capture(uint32_t *pixels);
static void prove(void);
static uint64_t uptime(void);
static void observe(uint64_t start, bool requested, bool committed);
#define PROVING (proof != nil)
#define LAP(step) lap(step)
#else
#define PROVING false
#define LAP(step) ((void)0)
#endif

// Lifetime

// The compositor can keep a released surface charged to the game. Keep
// it in the pool until it is free, or a quick return can cost a fourth.
static void trim_surfaces(void) {
    unsigned kept = MIN(surface_count, 1u);
    for (unsigned i = kept; i < surface_count; i++) {
        if (IOSurfaceIsInUse(surfaces[i])) surfaces[kept++] = surfaces[i];
        else CFRelease(surfaces[i]);
    }
    surface_count = kept;
    saw_second_in_use = kept > 1;
    busy = spare_frames = 0;
}

static bool fighting(void);

static void set_clock(bool on) {
#ifdef SIEGE_GRAND
    // Ask for timely callbacks only while frames are requested. Keep the
    // system's ordinary idle sleep policy and release the token on pause.
    static id<NSObject> activity;
    bool urgent = on && (PROVING || fighting());
    if (urgent && !activity) {
        activity = [NSProcessInfo.processInfo
            beginActivityWithOptions:NSActivityUserInitiatedAllowingIdleSystemSleep | NSActivityLatencyCritical
            reason:@"Drawing the siege at display refresh rate"];
    } else if (!urgent && activity) {
        [NSProcessInfo.processInfo endActivity:activity];
        activity = nil;
    }
#endif
    display_link.paused = !on;
    if (on || closed) {
        [trim_timer invalidate];
        trim_timer = nil;
    } else if (!trim_timer && surface_count > 1) {
        // Stepping or briefly covering a window should reuse the same pool.
        // Give busy surfaces a few more chances to retire, then let the app sleep.
        __block unsigned tries = 0;
        trim_timer = [NSTimer scheduledTimerWithTimeInterval:0.75 repeats:YES block:^(NSTimer *timer) {
            if (timer != trim_timer) return;
            if (!closed && display_link.paused && (!dirty || covered)) {
                trim_surfaces();
                if (surface_count > 1 && ++tries < 4) return;
#ifdef SIEGE_GRAND
                malloc_zone_pressure_relief(NULL, 0);
#endif
            }
            [timer invalidate];
            trim_timer = nil;
        }];
    }
}

#ifdef SIEGE_GRAND
// Reads the battle and the artwork, and writes only its own half of the pixels.
static void *draw_lower_half(void *unused) {
    (void)unused;
    pthread_setname_np("siege band");
    (void)game_thread_enter();
    for (;;) {
        dispatch_semaphore_wait(band_go, DISPATCH_TIME_FOREVER);
        if (!band_pixels) break;
        band_status = siege_band(state, STATE_WORDS, art, art_words, band_half, band_layer, 1, band_pixels, HALF_PIXELS);
        if (game_last_trap_code())
            strlcpy(band_trap, game_last_trap_msg() ?: "Blood trap", sizeof band_trap);
        dispatch_semaphore_signal(band_done);
    }
    game_thread_leave();
    return NULL;
}

// Optional. Without the worker every frame is drawn on the main thread.
static void start_worker(void) {
    pthread_attr_t attr;
    if (NSProcessInfo.processInfo.activeProcessorCount < 2 || pthread_attr_init(&attr)) return;
    band_go = dispatch_semaphore_create(0);
    band_done = dispatch_semaphore_create(0);
    // Semaphores do not lend priority, so the worker needs the same class as the main thread.
    band_ready = band_go && band_done && !pthread_attr_setstacksize(&attr, BAND_STACK) &&
                 !pthread_attr_set_qos_class_np(&attr, QOS_CLASS_USER_INTERACTIVE, 0) &&
                 !pthread_create(&band_thread, &attr, draw_lower_half, NULL);
    pthread_attr_destroy(&attr);
    if (!band_ready) {
        band_go = band_done = nil;
        NSLog(@"siege: no drawing worker, using one thread");
    }
}

// draw_bands always collects the worker before returning, so it is parked here and leaves at once.
static void stop_worker(void) {
    if (!band_ready) return;
    band_ready = false;
    band_pixels = NULL;
    dispatch_semaphore_signal(band_go);
    pthread_join(band_thread, NULL);
    band_go = band_done = nil;
}
#endif

static void close_game(void) {
    static bool done;
    closed = true;
    if (done) return;
    done = true;
    set_clock(false);
    [display_link invalidate];
    display_link = nil;
    picture.contents = nil;
    [CATransaction flush];
    while (surface_count) CFRelease(surfaces[--surface_count]);
#ifdef SIEGE_GRAND
    stop_worker(); // Before the artwork goes away.
    if (snapshots) fclose(snapshots);
    snapshots = NULL;
#endif
    free(art);
    art = NULL;
    game_thread_leave();
}

static _Noreturn void die(NSString *why) {
    closed = true; // An alert runs its own event loop. Keep the game out of it.
    set_clock(false);
#ifdef SIEGE_PROOF
    if (PROVING) {
        fprintf(stderr, "siege: %s\n", why.UTF8String);
        close_game();
        exit(1);
    }
#endif
    NSLog(@"siege: %@", why);
    NSAlert *alert = [NSAlert new];
    alert.alertStyle = NSAlertStyleCritical;
    alert.messageText = @"The game has to close.";
    alert.informativeText = why;
    [alert runModal];
    close_game();
    exit(1);
}

// Blood

static void stop_on_trap(const char *entry) {
    if (!game_last_trap_code()) return;
    die([NSString stringWithFormat:@"%s: %s", entry, game_last_trap_msg() ?: "Blood trap"]);
}

static void must(const char *entry, uint32_t status) {
    stop_on_trap(entry);
    if (status != 1) die([NSString stringWithFormat:@"%s returned %u", entry, status]);
}

static bool fighting(void) { return state[MODE] == PLAYING && !state[RESULT]; }

#ifdef SIEGE_GRAND
// The replay cache is optional. Write only the exact instant before any
// cast on the boundary tick. Blood validates the seed and matching orders.
static void advance_grand(uint32_t ticks) {
    enum { STEP = 300 };
    while (ticks && !state[RESULT]) {
        uint32_t amount = MIN(ticks, STEP - state[TICK] % STEP);
        must("siege_tick", siege_tick(amount, state, STATE_WORDS, &no_cache, 0));
        ticks -= amount;
        if (state[TICK] && state[TICK] % STEP == 0 && state[TICK] < 3600 && snapshots) {
            off_t at = (off_t)(state[TICK] / STEP - 1) * sizeof state;
            if (pwrite(fileno(snapshots), state, sizeof state, at) != sizeof state) {
                fclose(snapshots);
                snapshots = NULL;
            }
        }
    }
}
#endif

static void advance(uint32_t ticks) {
    LAP(NONE);
#ifdef SIEGE_GRAND
    advance_grand(ticks);
#else
    must("siege_tick", siege_tick(ticks, state, STATE_WORDS, history, CACHE_WORDS));
#endif
    LAP(PLAY);
    dirty = true;
}

static uint32_t input(uint32_t kind, Spot at) {
#ifdef SIEGE_GRAND
    const bool can_seek = kind == REWIND || kind == CLICK || kind == DEMO || kind == BEGIN_OR_PAUSE;
    const size_t bytes = CACHE_WORDS * sizeof(uint32_t);
    void *cache = can_seek && snapshots ? mmap(NULL, bytes, PROT_READ, MAP_PRIVATE,
                                               fileno(snapshots), 0) : MAP_FAILED;
    uint32_t status = siege_event(kind, at.x, at.y, state, STATE_WORDS,
                                  cache == MAP_FAILED ? &no_cache : cache, cache == MAP_FAILED ? 0 : CACHE_WORDS);
    if (cache != MAP_FAILED) munmap(cache, bytes);
#else
    uint32_t status = siege_event(kind, at.x, at.y, state, STATE_WORDS, history, CACHE_WORDS);
#endif
    stop_on_trap("siege_event");
    if (!status) NSLog(@"siege: input %u at %u, %u is invalid", kind, at.x, at.y);
    return status;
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
#ifdef SIEGE_PROOF
    allocations++;
#endif
    // A wide display would oversaturate untagged colors.
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CFPropertyListRef profile = space ? CGColorSpaceCopyPropertyList(space) : NULL;
    if (profile) {
        IOSurfaceSetValue(surface, kIOSurfaceColorSpace, profile);
        CFRelease(profile);
    }
    if (space) CGColorSpaceRelease(space);
    return surface;
}

// During a live resize AppKit commits the picture along with the window.
static void commit_picture(void) {
    if (!stage.inLiveResize) [CATransaction flush];
}

// The compositor can hold every surface until it gets the picture again. Setting the same contents may not
// count as a change. Both assignments share a transaction, so the screen never goes blank.
static void resubmit(void) {
    id current = picture.contents;
    picture.contents = nil;
    picture.contents = current;
    commit_picture();
}

// Prefer the most recent safe surface so we can tell when the oldest
// is surplus. Never write the front. A newly queued picture may appear
// free until the compositor acquires it, so require an observed release
// to use the picture just behind the front.
static unsigned next_surface(void) {
    if (surface_count >= 2) {
        if (IOSurfaceIsInUse(surfaces[1])) saw_second_in_use = true;
        else if (saw_second_in_use) {
#ifdef SIEGE_PROOF
            early_reuse++;
#endif
            return 1;
        }
    }
    for (unsigned i = 2; i < surface_count; ++i) {
        if (!IOSurfaceIsInUse(surfaces[i])) return i;
    }
    return surface_count;
}

#ifdef SIEGE_GRAND
// Draws a close view as two halves at once. Returns false if the caller should draw the whole frame.
// Never return or die between the signal and the wait. The worker is still using the pixels.
static bool draw_bands(uint32_t *pixels) {
    if (!band_ready) return false;
    uint32_t bands = siege_bands(state, STATE_WORDS);
    stop_on_trap("siege_bands");
    if (bands != 2) return false;

    band_pixels = pixels + HALF_PIXELS;
    band_half = halfway;
    for (unsigned layer = 0; layer < 2; layer++) {
        band_layer = layer;
        dispatch_semaphore_signal(band_go);
        uint32_t upper = siege_band(state, STATE_WORDS, art, art_words, halfway, layer, 0, pixels, HALF_PIXELS);
        dispatch_semaphore_wait(band_done, DISPATCH_TIME_FOREVER);

        stop_on_trap("siege_band");
        if (*band_trap) die([NSString stringWithFormat:@"siege_band on the worker: %s", band_trap]);
        uint32_t finished = 0;
        if (upper == 1 && band_status == 1) {
            finished = siege_finish(state, STATE_WORDS, art, art_words, halfway, layer, aim.x, aim.y, pixels, PIXELS);
            stop_on_trap("siege_finish");
        }
        if (finished != 1) {
            NSLog(@"siege: split drawing refused (%u, %u, %u), using one thread", upper, band_status, finished);
            stop_worker();
            return false;
        }
    }
#ifdef SIEGE_PROOF
    banded_frames++;
#endif
    return true;
}
#endif

static void draw_picture(uint32_t *pixels) {
#ifdef SIEGE_GRAND
    if (draw_bands(pixels)) return;
#endif
    if (halfway) {
        must("siege_between", siege_between(state, STATE_WORDS, art, art_words, aim.x, aim.y, pixels, PIXELS));
    } else {
        must("siege_draw", siege_draw(state, STATE_WORDS, art, art_words, state[MODE], state[SELECTED],
                                      aim.x, aim.y, pixels, PIXELS));
    }
}

// Returns false while every surface is in use. The last picture stays up, so try again next refresh.
static bool present(void) {
    bool front_in_use = surface_count && IOSurfaceIsInUse(surfaces[0]);
    unsigned index = next_surface();
#ifdef SIEGE_GRAND
    // A fourth picture would cost 5 MiB. If all three are busy, give
    // the compositor a bounded chance to return one before skipping.
    if (index == SURFACES) {
#ifdef SIEGE_PROOF
        uint64_t start = uptime();
#endif
        CFTimeInterval until = MIN(deadline + 0.001, CACurrentMediaTime() + 0.0045);
        while (index == SURFACES && CACurrentMediaTime() < until) {
            usleep(100);
            index = next_surface();
        }
#ifdef SIEGE_PROOF
        uint64_t elapsed = uptime() - start;
        pressure.attempts++;
        pressure.total += elapsed;
        pressure.longest = MAX(pressure.longest, elapsed);
        if (index == SURFACES) {
            pressure.abandoned += elapsed;
            pressure.longest_streak = MAX(pressure.longest_streak, busy + 1);
        }
#endif
    }
#endif
    // Keep the three-surface pool stable while moving. Releasing and
    // immediately replacing an in-flight surface can temporarily cost
    // another full picture. All profiles still shrink to one when idle.
    if (index + 1 >= surface_count) spare_frames = 0;
    else if (SURFACES > 3 && ++spare_frames >= (smooth ? 4u : 2u) * TICK_RATE) {
        CFRelease(surfaces[--surface_count]);
        spare_frames = 0;
    }
    if (index == SURFACES) {
        if (++busy % RESUBMIT_INTERVAL == FIRST_RESUBMIT) resubmit();
        return false;
    }
    IOSurfaceRef surface = index < surface_count ? surfaces[index] : create_surface();
    if (index == surface_count) surface_count++;
    busy = 0;
    if (IOSurfaceLock(surface, 0, NULL)) die(@"could not lock a surface");
    uint32_t *pixels = IOSurfaceGetBaseAddress(surface);
    LAP(NONE);
    draw_picture(pixels);
    LAP(DRAW);
#ifdef SIEGE_PROOF
    capture(pixels);
#endif
    if (IOSurfaceUnlock(surface, 0, NULL)) die(@"could not unlock a surface");

    // It may have been acquired during the draw or the wait above.
    if (index && !front_in_use) front_in_use = IOSurfaceIsInUse(surfaces[0]);
    memmove(surfaces + 1, surfaces, index * sizeof *surfaces);
    surfaces[0] = surface;
    saw_second_in_use = front_in_use;
    picture.contents = (__bridge id)surface;
    commit_picture();
    LAP(COMMIT);
    dirty = false;
    return true;
}

// Clock

static void wake(void) {
    dirty = true;
    if (!covered) set_clock(true);
}

// Only the display pace changes. The simulation, cooldowns and recordings always use 60 Hz.
static void set_smooth(bool enabled) {
    smooth = enabled;
    halfway = false;
    const float target = smooth ? 2 * TICK_RATE : TICK_RATE;
    display_link.preferredFrameRateRange = CAFrameRateRangeMake(TICK_RATE, target, target);
#ifdef SIEGE_GRAND
    NSString *title = @"Fractara · Emberfall Grand Siege";
#elif defined SIEGE_LEGION
    NSString *title = @"Fractara · Emberfall Legions";
#else
    NSString *title = @"Fractara · The Siege of Emberfall";
#endif
    window.title = smooth ? [title stringByAppendingString:@" · Smooth"] : title;
}

static void refresh(CFTimeInterval now) {
    if (closed) return;
#ifdef SIEGE_PROOF
    if (PROVING && !realtime) {
        if (!display_link.paused) prove();
        return;
    }
    uint64_t start = realtime ? uptime() : 0;
#endif
    if (fighting()) {
        backlog = last ? MIN(backlog + MAX(now - last, 0.0) * TICK_RATE, MAX_TICKS) : 0;
        last = now;
        // Rounding up the last quarter keeps timestamp jitter at 60 Hz from alternating 0 and 2 ticks.
        uint32_t ticks = backlog >= 0.75 ? (uint32_t)(backlog + 0.25) : 0;
        if (ticks) {
            backlog -= ticks;
            halfway = false;
            advance(ticks);
        } else if (smooth && !halfway && backlog >= 0.25) {
            halfway = true;
            dirty = true;
        }
    }
    bool requested = dirty;
    bool committed = requested && present();
#ifdef SIEGE_PROOF
    if (realtime) return observe(start, requested, committed);
#else
    (void)committed;
#endif
    if (fighting()) return;
    last = 0;
    if (!dirty) set_clock(false); // Settled. Input wakes it.
}

static void command(uint32_t kind, Spot at) {
    if (closed) return;
    if (input(kind, at) != 1) {
        if (PROVING) die([NSString stringWithFormat:@"control %u failed", kind]);
        return;
    }
    if (!fighting()) {
        last = 0; // Time stops here, even if no refresh comes before play resumes.
        halfway = false;
    }
    wake();
}

static void act(uint32_t kind, Spot at) {
    if (!PROVING) command(kind, at);
}

static void cover_window(bool hidden) {
    covered = hidden;
    if (hidden) {
        command(PAUSE, (Spot){0, 0});
        set_clock(false);
    } else if (dirty) wake(); // Redraw the paused game. Only the player can resume it.
}

static void press(uint32_t kind) { act(kind, (Spot){0, 0}); }

static void aim_at(Spot at) {
    if (closed || PROVING || (at.x == aim.x && at.y == aim.y)) return;
    aim = at;
    if (fighting()) wake();
}

static void aim_away(void) { aim_at((Spot){UINT32_MAX, UINT32_MAX}); }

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

#ifdef SIEGE_GRAND
- (void)resetCursorRects {
    [super resetCursorRects];
    NSRect area = picture.frame;
    CGFloat sx = NSWidth(area) / WIDTH, sy = NSHeight(area) / HEIGHT;
    NSRect grip = NSMakeRect(NSMinX(area) + NSMinX(score) * sx, NSMaxY(area) - NSMaxY(score) * sy,
                             NSWidth(score) * sx, NSHeight(score) * sy);
    [self addCursorRect:grip cursor:NSCursor.openHandCursor];
}
#endif

// Follows the pointer. Returns false in the bars. AppKit starts at the bottom left.
- (bool)point:(NSEvent *)event {
    NSPoint p = [self convertPoint:event.locationInWindow fromView:nil];
    NSRect area = picture.frame;
    CGFloat x = floor((p.x - NSMinX(area)) * WIDTH / area.size.width);
    CGFloat y = floor((NSMaxY(area) - p.y) * HEIGHT / area.size.height);
    bool inside = x >= 0 && x < WIDTH && y >= 0 && y < HEIGHT;
    if (inside) aim_at((Spot){(uint32_t)x, (uint32_t)y});
    else aim_away();
    return inside;
}

// The click that activates the window never gets here, so it cannot cast a power.
- (void)mouseDown:(NSEvent *)event {
#ifdef SIEGE_GRAND
    title_press = nil;
#endif
    if (![self point:event]) {
#ifdef SIEGE_GRAND
        [window performWindowDragWithEvent:event]; // The bars have no game controls.
#endif
        return;
    }
#ifdef SIEGE_LEGION
    if (event.modifierFlags & NSEventModifierFlagControl) { act(ZOOM, aim); return; }
#endif
#ifdef SIEGE_GRAND
    if (NSPointInRect(NSMakePoint(aim.x, aim.y), score)) {
        title_press = event;
        return;
    }
#endif
    act(CLICK, aim);
}
#ifdef SIEGE_LEGION
- (void)rightMouseDown:(NSEvent *)event { if ([self point:event]) act(ZOOM, aim); }
#endif
- (void)mouseEntered:(NSEvent *)event { [self point:event]; }
- (void)mouseMoved:(NSEvent *)event { [self point:event]; }
- (void)mouseDragged:(NSEvent *)event {
#ifdef SIEGE_GRAND
    if (title_press) {
        NSPoint from = title_press.locationInWindow, to = event.locationInWindow;
        if (hypot(to.x - from.x, to.y - from.y) < 4) return;
        NSEvent *down = title_press;
        title_press = nil; // AppKit can consume the mouse-up during a drag.
        [window performWindowDragWithEvent:down];
        return;
    }
#endif
    [self point:event];
}
#ifdef SIEGE_GRAND
- (void)mouseUp:(NSEvent *)event {
    (void)event;
    NSEvent *down = title_press;
    title_press = nil;
    if (down && [self point:down]) act(CLICK, aim); // Also reveals a hidden HUD.
}
#endif
- (void)mouseExited:(NSEvent *)event { (void)event; aim_away(); }

- (void)keyDown:(NSEvent *)event { // Never passed on, because an unhandled key beeps.
    const NSEventModifierFlags chord =
        NSEventModifierFlagCommand | NSEventModifierFlagControl | NSEventModifierFlagOption;
    if (event.modifierFlags & chord) return;
#ifdef SIEGE_LEGION
    switch (event.keyCode) {
        case kVK_LeftArrow: press(WEST); return;
        case kVK_RightArrow: press(EAST); return;
        case kVK_UpArrow: press(NORTH); return;
        case kVK_DownArrow: press(SOUTH); return;
    }
#endif
    if (event.ARepeat) return;
    NSString *key = event.charactersIgnoringModifiers.lowercaseString; // Follows the keyboard layout.
    unichar letter = key.length ? [key characterAtIndex:0] : 0;
    // The number row is also usable on layouts that need Shift to type those numbers.
    if (event.keyCode == kVK_ANSI_1) letter = '1';
    if (event.keyCode == kVK_ANSI_2) letter = '2';
    if (event.keyCode == kVK_ANSI_3) letter = '3';
    if (letter > 127) { // Match the web player's physical shortcuts on non-Latin layouts.
        switch (event.keyCode) {
        case kVK_ANSI_A: letter = 'a'; break;
        case kVK_ANSI_T: letter = 't'; break;
        case kVK_ANSI_V: letter = 'v'; break;
        case kVK_ANSI_H: letter = 'h'; break;
        case kVK_ANSI_L: letter = 'l'; break;
        case kVK_ANSI_D: letter = 'd'; break;
        case kVK_ANSI_F: letter = 'f'; break;
        case kVK_ANSI_Z: letter = 'z'; break;
        case kVK_ANSI_Q: letter = 'q'; break;
        case kVK_ANSI_W: letter = 'w'; break;
        case kVK_ANSI_E: letter = 'e'; break;
        case kVK_ANSI_R: letter = 'r'; break;
        case kVK_ANSI_P: letter = 'p'; break;
        case kVK_ANSI_Period: letter = '.'; break;
        }
    }
    switch (letter) {
    case '1': case 'q': press(1); break;
    case '2': case 'w': press(2); break;
    case '3': case 'e': press(3); break;
    case ' ': case 'p': case NSCarriageReturnCharacter: case NSEnterCharacter: press(BEGIN_OR_PAUSE); break;
    case 'r': press(RESTART); break;
    case 0x1b: press(PAUSE); break; // Escape
    case '.': press(STEP); break;
    case 'a': press(AUTOPILOT); break;
#ifdef SIEGE_LEGION
    case 'h': press(HUD); break;
    case 'l': press(LIGHT); break;
    case 'd': press(DEMO); break;
    case 't': case 'v': {
        const uint32_t action = letter == 't' ? TRACK : ZOOM;
        if (aim.x < WIDTH && aim.y < HEIGHT) act(action, aim);
        else press(action);
        break;
    }
#endif
    case 'f':
        if (!closed && !PROVING) {
            set_smooth(!smooth);
            wake();
        }
        break;
    case 'z': press(REWIND); break;
    }
}
@end

// Window

#ifdef SIEGE_GRAND
// Without the frame, AppKit normally declines keyboard focus and the
// Window menu actions look for title-bar buttons. Dispatch them directly.
@interface SiegeWindow : NSWindow
@end
@implementation SiegeWindow
- (BOOL)canBecomeKeyWindow { return YES; }
- (BOOL)canBecomeMainWindow { return YES; }
- (void)performClose:(id)sender { (void)sender; [self close]; }
- (void)performMiniaturize:(id)sender { [self miniaturize:sender]; }
- (void)performZoom:(id)sender { [self zoom:sender]; }
- (void)centerBattle:(id)sender { (void)sender; [self center]; }
- (BOOL)validateMenuItem:(NSMenuItem *)item {
    if (item.action == @selector(performClose:)) return YES;
    if (item.action == @selector(performMiniaturize:) || item.action == @selector(performZoom:) ||
        item.action == @selector(centerBattle:)) return !self.miniaturized;
    return [super validateMenuItem:item];
}
- (NSAccessibilitySubrole)accessibilitySubrole { return NSAccessibilityStandardWindowSubrole; }
@end
#endif

static void open_menus(void) {
    NSMenu *bar = [NSMenu new], *app = [NSMenu new], *view = [[NSMenu alloc] initWithTitle:@"Window"];
    [bar addItemWithTitle:@"Fractara" action:nil keyEquivalent:@""].submenu = app;
    [bar addItemWithTitle:@"Window" action:nil keyEquivalent:@""].submenu = view;
    [app addItemWithTitle:@"Quit Fractara" action:@selector(terminate:) keyEquivalent:@"q"];
    [view addItemWithTitle:@"Close" action:@selector(performClose:) keyEquivalent:@"w"];
#ifdef SIEGE_GRAND
    [view addItemWithTitle:@"Minimize" action:@selector(performMiniaturize:) keyEquivalent:@"m"];
    [view addItemWithTitle:@"Zoom" action:@selector(performZoom:) keyEquivalent:@""];
    [view addItemWithTitle:@"Move to Center" action:@selector(centerBattle:) keyEquivalent:@""];
    for (NSMenuItem *item in view.itemArray) item.target = window;
    NSApp.windowsMenu = view;
#endif
    NSApp.mainMenu = bar;
}

static void open_window(void) {
    NSWindow.allowsAutomaticWindowTabbing = NO; // Also keeps tab commands out of the menus.
#ifdef SIEGE_GRAND
    Class kind = SiegeWindow.class;
    const NSWindowStyleMask frame = NSWindowStyleMaskBorderless;
#else
    Class kind = NSWindow.class;
    const NSWindowStyleMask frame = NSWindowStyleMaskTitled;
#endif
    const NSWindowStyleMask style = frame | NSWindowStyleMaskClosable |
                                    NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable;
    NSScreen *screen = NSScreen.mainScreen ?: NSScreen.screens.firstObject;
    NSRect content = NSMakeRect(0, 0, 1190, 669);
    if (screen) {
        NSSize room = [NSWindow contentRectForFrameRect:screen.visibleFrame styleMask:style].size;
        CGFloat scale = MIN(1, MIN(room.width / content.size.width, room.height / content.size.height));
        content.size = NSMakeSize(floor(content.size.width * scale), floor(content.size.height * scale));
    }
    window = [[kind alloc] initWithContentRect:content styleMask:style backing:NSBackingStoreBuffered defer:NO];
#ifdef SIEGE_GRAND
    window.animationBehavior = NSWindowAnimationBehaviorNone;
#endif
    window.releasedWhenClosed = NO; // ARC owns it.
    window.restorable = NO;
    window.contentMinSize = NSMakeSize(WIDTH / 4, HEIGHT / 4);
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
    const NSTrackingAreaOptions tracking = NSTrackingMouseMoved | NSTrackingMouseEnteredAndExited |
                                           NSTrackingActiveInKeyWindow | NSTrackingInVisibleRect;
    [stage addTrackingArea:[[NSTrackingArea alloc] initWithRect:NSZeroRect options:tracking owner:stage userInfo:nil]];
    window.contentView = stage;
    [stage fit]; // The view has no display scale until it joins the window.
    [window makeFirstResponder:stage];
    [window center];
    window.delegate = host;

    display_link = [stage displayLinkWithTarget:host selector:@selector(displayRefreshed:)];
    set_smooth(smooth);
    display_link.paused = YES;
    // Common modes keep the battle moving while AppKit tracks a resize.
    [display_link addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];
}

static void load_art(void) {
    NSString *path = [NSBundle.mainBundle pathForResource:@"field" ofType:@"rpk"];
    NSData *packed = path ? [NSData dataWithContentsOfFile:path options:NSDataReadingMappedIfSafe error:nil] : nil;
    if (packed.length <= sizeof art_words) die(@"field.rpk is missing or truncated");
    [packed getBytes:&art_words length:sizeof art_words];
    if (!art_words || art_words > ART_LIMIT) die(@"field.rpk declares an invalid size");
    const uLongf expected = art_words * sizeof *art;
    uLongf size = expected;
    art = malloc(expected);
    if (!art) die(@"not enough memory for the artwork");
    const Bytef *stream = (const Bytef *)packed.bytes + sizeof art_words;
    uLong length = packed.length - sizeof art_words;
    if (uncompress2((Bytef *)art, &size, stream, &length) != Z_OK || size != expected ||
        length != packed.length - sizeof art_words)
        die(@"field.rpk is damaged or has the wrong size");
    must("siege_prepare", siege_prepare(art, art_words, 1)); // The Mac displays BGRA.
}

@implementation Host
- (void)displayRefreshed:(CADisplayLink *)sender {
#ifdef SIEGE_GRAND
    deadline = sender.targetTimestamp;
#ifdef SIEGE_PROOF
    if (realtime) {
        double lead = deadline - CACurrentMediaTime();
        double half_interval = (deadline - sender.timestamp) * 0.5;
        arrival = lead <= 0 ? &past : lead < half_interval ? &short_lead : &normal_lead;
    }
#endif
    // AppKit can queue the first callback behind window setup. A stale
    // timestamp would make the first move jump several ticks forward.
    CFTimeInterval now = sender.timestamp;
    if (!last) now += MAX(CACurrentMediaTime() - deadline, 0.0);
    refresh(now);
#else
    refresh(sender.timestamp);
#endif
}

- (void)applicationDidFinishLaunching:(NSNotification *)note {
    (void)note;
    (void)game_thread_enter(); // Registers cleanup only. Its result is undocumented.
    @autoreleasepool { load_art(); }
#ifdef SIEGE_GRAND
    snapshots = tmpfile();
    if (snapshots && ftruncate(fileno(snapshots), CACHE_WORDS * sizeof(uint32_t)) != 0) {
        fclose(snapshots);
        snapshots = NULL;
    }
    start_worker();
#endif
    if (tape_words) must("siege_watch", siege_watch(tape, tape_words, state, STATE_WORDS));
    else must("siege_reset", siege_reset(seed, state, STATE_WORDS));
    if (demo) must("siege_event", input(DEMO, (Spot){0, 0}));
    @autoreleasepool {
        open_window();
        open_menus();
    }
#ifdef SIEGE_GRAND
    // Return transient launch allocations before paging in the surfaces.
    malloc_zone_pressure_relief(NULL, 0);
#endif
    if (!PROVING) present(); // The window opens on the army. A proof waits for a real refresh.
    [window makeKeyAndOrderFront:nil];
    if (!PROVING && fighting()) wake();
    [NSApp activateIgnoringOtherApps:YES]; // Started from a terminal or Xcode, it opens behind otherwise.
#ifdef SIEGE_PROOF
    if (PROVING) {
        [NSTimer scheduledTimerWithTimeInterval:(full_battle ? (smooth ? 300 : 180) : 60) repeats:NO block:^(NSTimer *limit) {
            (void)limit;
            die(@"the proof timed out. Keep the window visible.");
        }];
        wake();
    }
#endif
}

- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)app { (void)app; return YES; }
- (BOOL)applicationSupportsSecureRestorableState:(NSApplication *)app { (void)app; return YES; }
- (void)applicationWillTerminate:(NSNotification *)note {
    (void)note;
#ifdef SIEGE_PROOF
    if (PROVING) die(@"the app closed before the proof finished"); // AppKit would exit with 0.
#endif
    close_game();
}

- (void)windowDidResignKey:(NSNotification *)note {
    (void)note;
#ifdef SIEGE_GRAND
    title_press = nil;
#endif
    press(PAUSE);
    aim_away();
}
- (void)windowDidChangeOcclusionState:(NSNotification *)note { // A covered window gets no refreshes.
    (void)note;
    if (!closed && !PROVING) cover_window(!(window.occlusionState & NSWindowOcclusionStateVisible));
}
@end

#ifdef SIEGE_PROOF
// Play up to a minute, with optional half steps. A frame counts once its Core Animation
// transaction is flushed. That does not establish when, or whether, a panel lit up.

static uint64_t lap_start, lap_total[STAGES], proof_start;
enum { MAX_SAMPLES = 2 * TICK_RATE * 60 + 1 };
static uint64_t times[STAGES][MAX_SAMPLES]; // Only the proof app retains samples.
static NSMutableArray<NSNumber *> *captured_ticks;
static unsigned samples_taken[STAGES];
static unsigned proof_frames, proof_refreshes, proof_retries;
static unsigned pool_frames[SURFACES];
static uint64_t active_bytes, active_samples;

static uint64_t uptime(void) { return clock_gettime_nsec_np(CLOCK_UPTIME_RAW); }

// Charges the time since the last lap to a step.
static void sample(int step, uint64_t spent) {
    if (samples_taken[step] >= MAX_SAMPLES) die(@"proof sample limit exceeded");
    lap_total[step] += spent;
    times[step][samples_taken[step]++] = spent;
}

static void lap(int step) {
    uint64_t now = uptime(), spent = now - lap_start;
    lap_start = now;
    if (step != NONE) sample(step, spent);
}

static int compare_ns(const void *a, const void *b) {
    uint64_t x = *(const uint64_t *)a, y = *(const uint64_t *)b;
    return (x > y) - (x < y);
}

static NSDictionary *distribution(unsigned step) {
    unsigned n = samples_taken[step];
    if (!n) die(@"no timing samples for this step");
    uint64_t *ns = times[step];
    qsort(ns, n, sizeof *ns, compare_ns);
    return @{@"samples": @(n), @"total_ms": @(lap_total[step] / 1e6),
             @"p50_ms": @(ns[(n * 50 - 1) / 100] / 1e6), @"p95_ms": @(ns[(n * 95 - 1) / 100] / 1e6),
             @"p99_ms": @(ns[(n * 99 - 1) / 100] / 1e6), @"max_ms": @(ns[n - 1] / 1e6)};
}

static bool recorded(void) {
    if (realtime) return false;
    uint32_t t = state[TICK];
    if (demo) {
#ifdef SIEGE_GRAND
        if (halfway && t == 300) return true;
        if (!halfway && t == 3300) return true;
#endif
        if (halfway) return t == 748 || t == 3159;
        // From the opening charge through the last moonlit counterattack.
        return t == 0 || t == 145 || t == 160 || t == 300 || t == 600 || t == 748 || t == 900 ||
               t == 1650 || t == 1950 || t == 2540 || t == 3100 || t == 3159 || t == 3445 || t == 3600;
    }
    if (full_battle) return !halfway && (t == 0 || t == 600 || t == 1800 || t == 3600);
    if (halfway) return t == 60;
#ifdef SIEGE_LEGION
    if (!tape_words && (t == 120 || t == 240)) return true;
#endif
    return t == 0 || t == 60 || t == 300;
}

static NSString *proof_file(NSString *type) {
    NSString *name = [NSString stringWithFormat:@"frame-%u%@.%@", state[TICK], halfway ? @".5" : @"", type];
    return [proof stringByAppendingPathComponent:name];
}

static void save(NSString *path, const void *bytes, size_t size) {
    NSData *data = [NSData dataWithBytesNoCopy:(void *)bytes length:size freeWhenDone:NO];
    if (![data writeToFile:path options:0 error:nil]) die([@"could not write " stringByAppendingString:path]);
}

// Normalize only the proof captures to the same RGBA as a browser canvas.
// The file gets its real name after the commit.
static void capture(uint32_t *pixels) {
#ifdef SIEGE_GRAND
    if (control_test) return;
#endif
    if (PROVING && recorded()) {
        must("siege_swap", siege_swap(pixels, PIXELS));
        save(proof_file(@"part"), pixels, PIXELS * sizeof *pixels);
        must("siege_swap", siege_swap(pixels, PIXELS));
    }
    LAP(NONE);
}

static void keep(void) {
    save(proof_file(@"bin"), state, sizeof state);
    if (rename(proof_file(@"part").fileSystemRepresentation, proof_file(@"rgba").fileSystemRepresentation))
        die(@"could not name a captured frame");
    if (!captured_ticks) captured_ticks = [NSMutableArray new];
    [captured_ticks addObject:@(state[TICK] + (halfway ? 0.5 : 0))];
}

static void cast(uint32_t power, uint32_t x, uint32_t y) {
    input(power, (Spot){0, 0});
    if (state[MODE] != PLAYING || state[SELECTED] != power || input(CLICK, (Spot){x, y}) != 1)
        die([NSString stringWithFormat:@"power %u was refused at tick %u", power, state[TICK]]);
}

static _Noreturn void write_proof(NSDictionary *receipt) {
    const NSJSONWritingOptions style = NSJSONWritingPrettyPrinted | NSJSONWritingSortedKeys;
    NSData *json = [NSJSONSerialization dataWithJSONObject:receipt options:style error:nil];
    if (!json) die(@"could not encode the receipt");
    save([proof stringByAppendingPathComponent:@"proof.json"], json.bytes, json.length);
    close_game();
    exit(0);
}

static struct rusage_info_v4 footprint(void) {
    struct rusage_info_v4 usage;
    if (proc_pid_rusage(getpid(), RUSAGE_INFO_V4, (rusage_info_t *)&usage)) die(@"could not read the footprint");
    return usage;
}

// The compositor can still hold a spare surface at the first trim. Wait for
// the player's bounded retries to finish before checking the idle result.
static void measure_idle(void (^check)(void)) {
    NSTimer *probe = [[NSTimer alloc] initWithFireDate:[NSDate dateWithTimeIntervalSinceNow:1.5]
                                             interval:0.125 repeats:YES block:^(NSTimer *timer) {
        if (trim_timer) return;
        [timer invalidate];
        check();
    }];
    [NSRunLoop.mainRunLoop addTimer:probe forMode:NSDefaultRunLoopMode];
}

#ifdef SIEGE_GRAND
static NSDictionary *arrival_counts(Arrivals a) {
    return @{@"on_time": @(a.on_time), @"past_target": @(a.late), @"busy_retries": @(a.busy)};
}
#endif

static void finish_proof(uint64_t end) {
    if (!active_samples) die(@"no active memory samples");
    struct rusage_info_v4 usage = footprint();
    NSArray *names = @[@"play", @"draw", @"commit", @"interval", @"work"];
    NSMutableDictionary *steps = [NSMutableDictionary new];
    for (unsigned i = PLAY; i < (realtime ? STAGES : INTERVAL); i++) steps[names[i - PLAY]] = distribution(i);
    size_t allocated = 0;
    for (unsigned i = 0; i < surface_count; i++) allocated += IOSurfaceGetAllocSize(surfaces[i]);
    NSMutableArray *counts = [NSMutableArray new];
    for (unsigned i = 0; i < SURFACES; i++) [counts addObject:@(pool_frames[i])];
    NSDictionary *receipt = @{
        @"seed": @(state[1]), @"ticks": @(state[TICK]),
        @"captured_ticks": captured_ticks ?: @[],
        @"clock": realtime ? @"display_timestamps" : @"one_frame_per_refresh",
        @"frames_committed": @(proof_frames), @"refreshes": @(proof_refreshes), @"busy_retries": @(proof_retries),
        @"main_to_first_commit_ms": @((first_picture - started_at) / 1e6),
        @"wall_ms": @((end - proof_start) / 1e6), // Includes saving the captures.
        @"art_bytes": @(art_words * sizeof *art), @"state_bytes": @(sizeof state), @"history_capacity_bytes": @(CACHE_WORDS * sizeof(uint32_t)),
#ifdef SIEGE_GRAND
        @"history_storage": snapshots ? @"temporary_file" : @"seed",
        @"banded_frames": @(banded_frames),
        @"surface_wait": @{
            @"attempts": @(pressure.attempts), @"longest_retry_streak": @(pressure.longest_streak),
            @"total_ms": @(pressure.total / 1e6), @"abandoned_ms": @(pressure.abandoned / 1e6),
            @"max_ms": @(pressure.longest / 1e6),
        },
        @"commits_past_target": realtime ? @(pressure.past_target) : NSNull.null,
        @"callback_lead": realtime ? @{
            @"already_past": arrival_counts(past),
            @"under_half_interval": arrival_counts(short_lead),
            @"at_least_half_interval": arrival_counts(normal_lead),
        } : NSNull.null,
#endif
        @"surfaces": @(surface_count), @"surface_bytes": @(allocated), @"early_reuse": @(early_reuse),
        @"surface_allocations": @(allocations), @"frames_by_pool_size": counts,
        @"mean_active_footprint_bytes": @(active_bytes / active_samples), @"active_samples": @(active_samples),
        @"peak_physical_footprint_bytes": @(usage.ri_lifetime_max_phys_footprint), @"steps": steps,
    };
#ifdef SIEGE_GRAND
    // Exercise the actual file-backed seek after the last capture. Tests
    // compare every soldier with the earlier frame, before any new order.
    if (demo && !realtime) {
        uint32_t before = state[TICK];
        must("rewind", input(REWIND, (Spot){0, 0}));
        if (state[TICK] + 300 != before) die(@"rewound to the wrong tick");
        save([proof stringByAppendingPathComponent:@"rewound.bin"], state, sizeof state);
    }
#endif
    if (!full_battle) write_proof(receipt);

    // Measure a settled victory screen separately, after the timed run.
    const IOSurfaceID front = IOSurfaceGetID(surfaces[0]);
    set_clock(false);
    measure_idle(^{
        if (!display_link.paused || dirty || surface_count != 1 || IOSurfaceGetID(surfaces[0]) != front ||
            picture.contents != (__bridge id)surfaces[0]) die(@"the result did not retain just its last picture");
        NSMutableDictionary *result = [receipt mutableCopy];
        result[@"idle_surface_bytes"] = @(IOSurfaceGetAllocSize(surfaces[0]));
        struct rusage_info_v4 final = footprint();
        result[@"idle_physical_footprint_bytes"] = @(final.ri_phys_footprint);
        result[@"peak_physical_footprint_bytes"] = @(final.ri_lifetime_max_phys_footprint);
        write_proof(result);
    });
}

// Observe the ordinary display-link scheduler, including missed deadlines
// and catch-up ticks. Never ask it to retry an elapsed half step. Measure
// commit-to-commit intervals separately from the work inside the callback.
static void observe(uint64_t start, bool requested, bool committed) {
    static uint64_t previous;
    static unsigned last_slot;
    proof_refreshes++;
    if (!committed) {
        if (requested) {
            proof_retries++;
#ifdef SIEGE_GRAND
            arrival->busy++;
#endif
        }
        return;
    }
    uint64_t end = uptime();
#ifdef SIEGE_GRAND
    if (CACurrentMediaTime() > deadline) {
        pressure.past_target++;
        arrival->late++;
    } else arrival->on_time++;
#endif
    unsigned slot = state[TICK] * 2 + halfway;
    if (!proof_frames) {
        if (slot != 0) die(@"missed the opening frame");
        first_picture = proof_start = end;
    } else {
        if (slot <= last_slot) die(@"duplicate or out-of-order presentation");
        sample(INTERVAL, end - previous);
    }
    sample(WORK, end - start);
    if (slot >= active_samples * 120 + 60) {
        active_bytes += footprint().ri_phys_footprint;
        active_samples++;
    }
    proof_frames++;
    pool_frames[surface_count - 1]++;
    previous = end;
    last_slot = slot;
    if (state[TICK] == 3600) return finish_proof(end);
    if (!fighting()) die(@"the demonstration stopped early");
}

#ifdef SIEGE_GRAND
// Exercise the real window handlers on display refreshes. Repeated brief
// occlusions should reuse the pool. A long one should give it back.
static void prove_controls(void) {
    if (!present()) return;
    unsigned frame = ++proof_frames;
    Spot center = {WIDTH / 2, HEIGHT / 2};
    Spot key = {0, 0};
    switch (frame % 30) {
    case 3: case 6: case 24: command(ZOOM, center); break;
    case 8: case 22: command(TRACK, center); break;
    case 10: case 20: command(HUD, key); break;
    case 12: case 18: command(LIGHT, key); break;
    case 15: {
        unsigned kept = surface_count;
        cover_window(true);
        if (surface_count != kept) die(@"a brief occlusion discarded queued surfaces");
        if (fighting() || !display_link.paused) die(@"a covered window did not pause");
        cover_window(false);
        if (fighting() || display_link.paused || !dirty) die(@"expected a redraw while paused");
        command(BEGIN_OR_PAUSE, key);
        break;
    }
    }
    if (frame == 361) {
        command(PAUSE, key);
        command(STEP, key);
        if (state[TICK] != 361 || fighting()) die(@"single step after pause failed");
        command(REWIND, key);
        if (state[TICK] != 61 || fighting()) die(@"rewind while paused failed");
        command(BEGIN_OR_PAUSE, key);
    }
    if (!fighting()) die(@"the game did not resume");
    if (frame == 420) {
        cover_window(true);
        measure_idle(^{
            if (surface_count != 1 || !display_link.paused) die(@"covered window retained spare surfaces");
            struct rusage_info_v4 end = footprint();
            write_proof(@{@"frames": @(proof_frames), @"ticks": @(state[TICK]), @"brief_occlusions": @(frame / 30),
                          @"banded_frames": @(banded_frames), @"surface_allocations": @(allocations),
                          @"idle_physical_footprint_bytes": @(end.ri_phys_footprint),
                          @"peak_physical_footprint_bytes": @(end.ri_lifetime_max_phys_footprint)});
        });
        return;
    }
    advance(1);
}
#endif

static void prove(void) {
#ifdef SIEGE_GRAND
    if (control_test) return prove_controls();
#endif
    if (!proof_start) proof_start = uptime();
    proof_refreshes++;
    if (!present()) {
        proof_retries++;
        return; // The same tick again next refresh.
    }
    uint64_t end = uptime();
    if (!proof_frames) first_picture = end;
    unsigned frame = proof_frames++;
    pool_frames[surface_count - 1]++;
    // Sample midway through each second, outside the step timers and
    // away from the opening frame and end-of-battle captures.
    unsigned hz = smooth ? 2 * TICK_RATE : TICK_RATE;
    if (frame % hz == hz / 2) {
        active_bytes += footprint().ri_phys_footprint;
        active_samples++;
    }
    if (state[TICK] != frame / (smooth ? 2 : 1)) die(@"the battle left the proof's schedule");
    if (recorded()) keep();
    if (halfway) {
        halfway = false;
        advance(1);
        return;
    }
    if (demo) {
        if (state[TICK] == (full_battle ? 3600 : 900)) return finish_proof(end);
        if (!fighting()) die(@"demo stopped unexpectedly");
    } else if (full_battle) {
        if (state[TICK] == 3600) return finish_proof(end);
        if (!state[TICK]) input(AUTOPILOT, (Spot){0, 0});
        if (!fighting()) die(@"agent failed to defend the gate");
    } else if (tape_words) {
        if (state[TICK] == 300) return finish_proof(end);
        if (!state[TICK]) input(BEGIN_OR_PAUSE, (Spot){0, 0});
    } else switch (state[TICK]) {
    case 0:
        input(BEGIN_OR_PAUSE, (Spot){0, 0});
        cast(2, 790, 420);
        break;
#ifdef SIEGE_LEGION
    case 60:
        input(ZOOM, (Spot){0, 0});
        input(EAST, (Spot){0, 0});
        cast(3, 774, 636); // Matches the unzoomed cast at 850, 500.
        break;
    case 180:
        input(ZOOM, (Spot){0, 0});
        cast(1, 594, 390);
        break;
    case 200: input(TRACK, (Spot){681, 382}); break;
    case 220: case 245: input(LIGHT, (Spot){0, 0}); break;
    case 260: input(TRACK, (Spot){0, 0}); break;
#else
    case 60: cast(3, 850, 500); break;
    case 180: cast(1, 594, 390); break;
#endif
    case 300: return finish_proof(end);
    }
    if (smooth) halfway = true;
    else advance(1);
}

static bool parse_arguments(int argc, char **argv) {
    for (int i = 1; i < argc; i++) { // Xcode adds arguments of its own.
        realtime = !strcmp(argv[i], "--proof-realtime");
        full_battle = realtime || !strcmp(argv[i], "--proof-agent");
#ifdef SIEGE_GRAND
        control_test = !strcmp(argv[i], "--proof-controls");
        full_battle |= control_test;
#endif
        if (!full_battle && strcmp(argv[i], "--proof")) continue;
        NSString *folder = i + 1 < argc ? @(argv[i + 1]) : nil;
        NSArray *files = folder.length ? [NSFileManager.defaultManager contentsOfDirectoryAtPath:folder error:nil] : nil;
        if (!files || files.count) {
            fputs("siege: --proof needs an existing empty folder\n", stderr);
            return false;
        }
        proof = folder;
        return true;
    }
    return true;
}
#endif

// The CLI has already checked and replayed the case. The player independently validates the
// length and lets Blood check every order. It never opens a case file or contacts another process.
static bool read_launch(int argc, char **argv) {
#ifdef SIEGE_GRAND
    smooth = true;
#endif
    bool seeded = false;
    for (int i = 1; i < argc; i++) {
#ifdef SIEGE_LEGION
        if (!strcmp(argv[i], "--demo")) { demo = true; continue; }
#endif
        if (!strcmp(argv[i], "--smooth")) { smooth = true; continue; }
        if (!strcmp(argv[i], "--standard")) { smooth = false; continue; }
        if (!strcmp(argv[i], "--seed")) {
            if (seeded || ++i >= argc || argv[i][0] < '0' || argv[i][0] > '9') return false;
            char *end;
            unsigned long long value = strtoull(argv[i], &end, 10);
            if (*end || value > UINT32_MAX) return false;
            seed = (uint32_t)value;
            seeded = true;
            continue;
        }
        if (strcmp(argv[i], "--watch")) continue;
        if (tape_words || ++i >= argc || strlen(argv[i]) > 4 * sizeof tape / 3) return false;
        NSData *data = [[NSData alloc] initWithBase64EncodedString:@(argv[i]) options:0];
        if (data.length < 12 || data.length > sizeof tape || data.length % sizeof *tape) return false;
        [data getBytes:tape length:data.length];
        tape_words = data.length / sizeof *tape;
    }
#ifdef SIEGE_PROOF
    if (realtime && (!demo || !smooth)) return false;
#endif
    return !tape_words || (!demo && !seeded);
}

int main(int argc, char **argv) {
    @autoreleasepool {
#ifdef SIEGE_PROOF
        started_at = uptime();
        if (!parse_arguments(argc, argv)) return 2;
#endif
        if (!read_launch(argc, argv)) {
            fputs("siege: invalid seed or recording\n", stderr);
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
