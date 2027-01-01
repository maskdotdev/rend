// Fingers, the wheel and the size of the window, for games that ask for them in the native Mac player. AppKit says what somebody
// does with a mouse, a trackpad or an edge of the window. engine/hands decides what the game hears of it, by the rules of a page.
// pixels.m includes this file once, before it opens a run. Main thread only.
#pragma once

_Static_assert(sizeof(hands_Plan) == 64 && sizeof(hands_View) == 56, "wrong numbers for the rules");
enum { LANDS, MOVES, LIFTS, VANISHES }; // A finger. See engine/hands.
enum { WHEEL_LINE = 40 };               // Points for one line of a wheel, as in the browsers of a Mac.

#ifdef REND_PREVIEW
static bool preview_paused;
#endif
static const hands_Plan plan = REND_HANDS;
static hands_Hands hands;
static const PixelTape *hands_from;   // What a preview plays again, whose size a run then has.
static uint32_t hands_first[8], hands_first_words; // The size of a preview that goes back to its beginning.
// The fingers on the trackpad that the game follows, by the name that AppKit has for each.
static NSMutableDictionary<id<NSCopying>, NSNumber *> *trackpad;

// The rules answer 0 only when Blood stopped.
static uint32_t hands_did(const char *entry, uint32_t status) {
    if (!status) die([NSString stringWithFormat:@"%s stopped", entry]);
    return status - 1;
}
#define HANDS(name, ...) hands_did("rend_hands_" #name, rend_hands_##name(&hands, 1, ##__VA_ARGS__))

static hands_View hands_view(void) {
    const NSSize size = stage.bounds.size;
    return (hands_View){
        .width = MAX(1, size.width), .height = MAX(1, size.height), .dense = MAX(1, window.backingScaleFactor),
        .top = fullscreen ? window.screen.safeAreaInsets.top : 0, // The camera of a laptop.
    };
}

// The window has another size, or somebody goes on with a run that had its own.
static void hands_changed(void) { (void)HANDS(changed, CACurrentMediaTime()); }

#ifdef TAPE_SCREEN
// Whether the game gets another size with the next tick.
static bool hands_resize(bool live) {
    const hands_View view = hands_view();
    return HANDS(resize, &plan, 1, &view, 1, CACurrentMediaTime(), live);
}
#endif

// Before a run opens. One that follows a recording has the size of its beginning, or the project's if it says none.
static void hands_open(const PixelTape *from) {
    [trackpad removeAllObjects];
    const hands_View view = hands_view();
#ifdef TAPE_SCREEN
    pointer_x = pointer_y = 0;
    pointed = false;
    if (from) {
        const uint32_t n = history[ARRIVED] = tape_first(from, TAPE_SCREEN, history + INBOX);
        (void)HANDS(follow, &plan, 1, history + INBOX, n);
        return;
    }
#else
    (void)from;
#endif
    history[ARRIVED] = HANDS(open, &plan, 1, &view, 1, hands_first, hands_first_words, history + INBOX, TAPE_BATCH);
}

// Puts what waits behind the messages of a tick. Without `live` only a size, since nobody plays. A recorded batch has its own, and
// nothing waits while a run follows one.
static uint32_t hands_take(bool live) {
    const uint32_t before = history[ARRIVED];
    return history[ARRIVED] = before + HANDS(take, live, history + INBOX + before, TAPE_BATCH - before);
}

// This tick counted. Nobody holds a finger of a recording.
static void hands_heard(uint32_t n, bool recorded) { (void)HANDS(heard, history + INBOX, n, recorded); }

// Nothing goes on after a pause, another window or a tick that did not count.
static void hands_interrupt(void) {
    [trackpad removeAllObjects];
    (void)HANDS(interrupt);
}

#if defined TAPE_WHEEL || defined TAPE_FINGERS
static bool hands_rest(void) {
#ifdef REND_PREVIEW
    if (preview_paused) return true;
#endif
#ifdef REND_TYPED_PRACTICE
    if (at_loss) return true;
#endif
    return closed || watching || demo || display_link.paused;
}
#endif

#ifdef TAPE_WHEEL
// Turns the wheel at a pixel of the stage by this many points of the window. A run that waits or is over has nothing to scroll.
static void hands_turn(bool pinch, NSPoint at, double across, double down) {
    if (hands_rest() || trackpad.count || flags & (WAITING | WON | LOST)) return;
    if (at.x < 0 || at.x >= stage_width || at.y < 0 || at.y >= stage_height) return;
    const double each = stage_width / NSWidth(viewport);
    (void)HANDS(turn, pinch, (uint32_t)at.x, (uint32_t)at.y, across * each, down * each);
}
#endif

#ifdef TAPE_FINGERS
// The whole trackpad is the whole stage. With Option held each finger on it counts, as in an app from an iPhone on a Mac. One that
// landed so counts until it lifts. Without Option they move the pointer and scroll as everywhere.
static void hands_touch(id<NSCopying> name, uint32_t touch, NSPoint at, bool option) {
    static uint64_t last_finger;
    if (touch == LANDS) {
        if (!option || hands_rest()) return;
        if (!trackpad) trackpad = [NSMutableDictionary new];
        trackpad[name] = @(++last_finger);
    }
    NSNumber *finger = trackpad[name];
    if (!finger) return;
    if (touch == LIFTS || touch == VANISHES) [trackpad removeObjectForKey:name];
    const double x = floor(at.x * stage_width), y = floor((1 - at.y) * stage_height); // AppKit starts at the bottom.
    (void)HANDS(finger, &plan, 1, finger.unsignedLongLongValue, touch,
                (uint32_t)MAX(x, 0.0), (uint32_t)MAX(y, 0.0));
}
#endif
