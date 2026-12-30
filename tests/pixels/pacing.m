// Checks how the Mac player waits for a free picture, with a planted display and no window: pacing ART LIST BROKEN.
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#include "pixel_quads.h"
#include <float.h>
#include <stdatomic.h>

static atomic_int taken; // How many pictures the display has set aside for a caller.
static atomic_int released; // How many have passed the display gate.

// A layer without a window that hands out a picture only when told, and otherwise blocks for a second like any other.
@interface Display : CAMetalLayer
@end
@implementation Display {
    dispatch_semaphore_t _free;
}
- (void)free {
    @synchronized(self) { if (!_free) _free = dispatch_semaphore_create(0); }
    dispatch_semaphore_signal(_free);
}
- (id<CAMetalDrawable>)nextDrawable {
    @synchronized(self) { if (!_free) _free = dispatch_semaphore_create(0); }
    id<CAMetalDrawable> next = [super nextDrawable];
    atomic_fetch_add(&taken, 1);
    if (dispatch_semaphore_wait(_free, dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC))) return nil;
    atomic_fetch_add(&released, 1);
    return next;
}
@end

static Display *display;
static NSData *list;
static int wrong, built;
static id<MTLSharedEvent> gate;

// Keep the two submitted lists on the GPU until the test releases them. No sleep has to guess how fast the card is.
static void hold(id<MTLCommandBuffer> work, id<CAMetalDrawable> next) {
    (void)next;
    [work encodeWaitForEvent:gate value:1];
}

static void expect(bool right, const char *what) {
    printf("%s %s\n", right ? "right " : "WRONG ", what);
    wrong += !right;
}

static bool show(double seconds) {
    char error[512] = "";
    uint32_t *words = quads_list(display, seconds);
    if (!words) return false;
    ++built;
    memcpy(words, list.bytes, list.length);
    if (!quads_show(error)) { fprintf(stderr, "pacing: %s\n", error); exit(1); }
    return true;
}

// The compositor can release a surface in the middle of a refresh. No second display callback drives this test.
static void late_surfaces(void) {
    for (int i = 0; i < 500 && !quads_trim(true, CACurrentMediaTime()); ++i) usleep(1000);
    expect(quads_trim(true, CACurrentMediaTime()), "the high refresh test starts with two idle lists");
    quads_delays = (QuadDelays){0};
    const int before = built;
    __block int retried = 0, newest = -1;
    __block bool main_thread = true;
    int deferred = 0;
    for (int i = 0; i < 16; ++i) {
        quads_ask(display);
        // One surface takes several refreshes. The others all become ready in the refresh that requested them.
        const int frames = i ? 1 : 60;
        for (int j = 0; j < frames; ++j) {
            deferred += quads_defer(display, DBL_MAX, ^{
                main_thread &= [NSThread isMainThread];
                newest = j;
                ++retried;
                show(0);
            });
        }
        [display free];
        for (int k = 0; k < 500 && retried == i; ++k) CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.002, false);
        if (!i) expect(newest == 59, "only the latest picture can use a long-delayed surface");
    }
    expect(deferred == 75 && retried == 16 && main_thread, "each delayed surface wakes just its latest refresh on the main thread");
    expect(built == before + 16, "each recovered surface produces one draw without waiting for the next refresh");
    expect(quads_delays.resumed == 16, "recovery counts submissions, even when several callbacks shared a request");
    expect(quads_delays.picture_checks == quads_delays.picture_misses + 16, "a ready surface is checked just once per picture");
    expect(display.maximumDrawableCount == 2, "recoveries in the same refresh do not demand another surface");

    for (int i = 0; i < 500 && !quads_trim(true, CACurrentMediaTime()); ++i) usleep(1000);
    __block bool stale = false;
    quads_ask(display);
    expect(!quads_defer(display, 0, ^{ stale = true; }), "an opening refresh keeps its original surface budget");
    [display free];
    expect(show(0.5), "the opening refresh consumes the same request");
    expect(quads_defer(display, DBL_MAX, ^{ stale = true; }), "a new request can yield even without prefetch");
    [display free];
    for (int i = 0; i < 500 && !quads_trim(true, CACurrentMediaTime()); ++i) usleep(1000);
    CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.01, false);
    expect(!stale && quads_trim(true, CACurrentMediaTime()), "hiding before delivery cancels the pending picture");
    expect(quads_defer(display, DBL_MAX, ^{ stale = true; }), "an animated refresh can wait again after reopening");
    expect(!quads_defer(display, 0, ^{ stale = true; }), "an opening refresh takes over an outstanding surface request");
    [display free];
    expect(show(0.5), "the new refresh uses that surface");
    CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.01, false);
    expect(!stale, "the old surface notification cannot draw over the new refresh");
    expect(quads_delays.resumed == 16, "an immediate draw and a cancelled draw do not count as recoveries");
}

// These surfaces arrive before the next callback, but too late to finish a picture. The next refresh
// uses the same answer. Missing every other picture must still trigger the extra surface.
static void expired_surfaces(void) {
    __block int expired = 0;
    int deferred = 0, used = 0;
    const int before = built;
    for (int i = 0; i < 16; ++i) {
        // Remove GPU pressure so every missed deadline comes from the display.
        for (int k = 0; k < 500 && !quads_trim(true, CACurrentMediaTime()); ++k) usleep(1000);
        deferred += quads_defer(display, DBL_MAX, ^{ ++expired; });
        [display free];
        for (int k = 0; k < 500 && expired == i; ++k) CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.002, false);
        if (!quads_defer(display, DBL_MAX, ^{}) && show(0)) ++used;
        if (i == 4) expect(display.maximumDrawableCount == 2, "a few expired offers keep the smaller pool");
    }
    expect(deferred == 16 && expired == 16 && used == 16 && built == before + 16,
           "the next refresh takes each expired surface without building an extra list");
    expect(display.maximumDrawableCount == 3, "regular missed deadlines count even if the surface arrived before the next refresh");
}

// Return both lists before releasing the surface. The callback deliberately leaves that surface
// for the next refresh. Only a list available before the cutoff could have used another surface.
static void list_then_surface(bool in_time) {
    const int before = built;
    __block int expired = 0;
    int held = 0, deferred = 0, both = 0, used = 0;
    for (int i = 0; i < 20; ++i) {
        gate = [quads_card() newSharedEvent];
        quads_watch = hold;
        [display free];
        held += show(0.5);
        [display free];
        held += show(0.5);
        quads_watch = NULL;
        quads_delays = (QuadDelays){0};
        const double deadline = in_time ? DBL_MAX : CACurrentMediaTime();
        deferred += quads_defer(display, deadline, ^{ ++expired; });
        gate.signaledValue = 1;
        for (int j = 0; j < 500 && !quads_delays.picture_misses; ++j)
            CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.002, false);
        both += quads_delays.list_misses && quads_delays.picture_misses;
        [display free];
        for (int j = 0; j < 500 && expired == i; ++j) CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.002, false);
        if (!quads_defer(display, DBL_MAX, ^{}) && show(0)) ++used;
    }
    expect(held == 40 && deferred == 20 && both == 20 && expired == 20 && used == 20 && built == before + 60,
           "after a busy list, each delayed surface is used on the next refresh");
    if (in_time) expect(display.maximumDrawableCount == 3, "a timely list can still be held up by the display");
    else expect(display.maximumDrawableCount == 2, "a list returned after the cutoff cannot be helped by a third surface");
}

static id<MTLCommandBuffer> finishing;
static void remember(id<MTLCommandBuffer> work, id<CAMetalDrawable> next) {
    (void)next;
    finishing = work;
}

static void quiet_display(void) {
    // Real completions, independent of machine speed. Recover an occasional slow offer
    // within its refresh. A single late answer must not restart the whole recovery.
    quads_watch = remember;
    int n = 0;
    while (n < 800 && display.maximumDrawableCount == 3) {
        if (n % 48 == 42) {
            __block bool used = false;
            if (!quads_defer(display, DBL_MAX, ^{ used = show(0); })) break;
            [display free];
            for (int j = 0; j < 500 && !used; ++j) CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.002, false);
            if (!used) break;
        } else {
            [display free];
            if (!show(0.5)) break;
        }
        [finishing waitUntilCompleted];
        finishing = nil;
        ++n;
    }
    quads_watch = NULL;
    expect(n >= 120, "a short lull does not retire the extra surface");
    expect(display.maximumDrawableCount == 2, "after recovery the player returns to two surfaces on its own");
}

// A faster renderer can still miss a group of refreshes waiting for the display.
// Repeat three late requests per 24 submissions, as on a busy 120 Hz layer.
// A missed offer followed by nineteen prompt ones must not be enough.
static void clusters(int hz) {
    expect(quads_trim(true, CACurrentMediaTime()), "the display starts a new series");
    quads_watch = remember;
    bool ok = true;
    for (int i = 0; i < 120; ++i) {
        quads_deadline(0, 1.0 / hz, 0, false);
        const bool missed = i < 60 ? i % 20 == 0 : (i - 60) % 24 < 3;
        if (missed && show(0)) { ok = false; break; }
        [display free];
        if (!show(0.5)) { ok = false; break; }
        [finishing waitUntilCompleted];
        finishing = nil;
        if (i == 59 || i == 84) expect(display.maximumDrawableCount == 2, "a short burst or isolated misses still use two surfaces");
    }
    quads_watch = NULL;
    if (hz == 120) expect(ok && display.maximumDrawableCount == 3, "recurring clusters at 120 Hz earn a third surface");
    else expect(ok && display.maximumDrawableCount == 2, "a slower clock keeps the original pressure threshold");
}

// A quiet GPU alone does not tell us that the display can release its third surface.
// Give real submissions known presentation times, without opening a window.
@interface Sample : NSObject
@property double presentedTime;
@end
@implementation Sample
@end

static int samples;
static double callback_start, delivery;
static void report_sample(double submission, void (^report)(id<MTLDrawable>)) {
    ++samples;
    Sample *item = [Sample new];
    (void)submission;
    item.presentedTime = callback_start + delivery;
    report((id<MTLDrawable>)item);
}

static bool delivered(void) {
    __block bool heard = false;
    dispatch_async(dispatch_get_main_queue(), ^{ heard = true; });
    for (int i = 0; i < 500 && !heard; ++i) CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.002, false);
    return heard;
}

static bool ready_frame(int hz) {
    // Account for work between the start of a refresh and the submission.
    callback_start = CACurrentMediaTime() - 0.125 / hz;
    quads_deadline(0, 1.0 / hz, callback_start, false);
    [display free];
    if (!show(0.5)) return false;
    [finishing waitUntilCompleted];
    finishing = nil;
    return true;
}

// A request which only resumes after its cutoff has already cost a refresh.
// Hold the drawing list free so that the display is the only cause.
static bool expired_offer(int hz, int extra) {
    quads_deadline(0, 1.0 / hz, 0, false);
    __block bool answered = false;
    for (int i = 0; i <= extra; ++i)
        if (!quads_defer(display, DBL_MAX, ^{ answered = true; })) return false;
    [display free];
    for (int i = 0; i < 500 && !answered; ++i) CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.002, false);
    if (!answered || quads_defer(display, DBL_MAX, ^{}) || !show(0)) return false;
    [finishing waitUntilCompleted];
    finishing = nil;
    return true;
}

static void repeated_expiry(int hz) {
    quads_watch = remember;
    bool ok = quads_trim(true, CACurrentMediaTime());
    for (int i = 0; ok && i < 4; ++i) {
        ok = expired_offer(hz, i == 0 ? 6 : 0) && display.maximumDrawableCount == 2;
        for (int j = 0; ok && j < 19; ++j) ok = ready_frame(hz);
    }
    expect(ok, "one expired offer in twenty keeps two surfaces");
    ok = ok && expired_offer(hz, 0) && display.maximumDrawableCount == 2 && expired_offer(hz, 0);
    if (hz > 80) expect(ok && display.maximumDrawableCount == 3, "two lost refreshes waiting for successive surfaces open a third");
    else expect(ok && display.maximumDrawableCount == 2, "two lost refreshes keep the smaller pool at 80 Hz and below");
    quads_watch = NULL;
    if (display.maximumDrawableCount == 3) quiet_display();
}

static void steady_layer(void) {
    quads_sample = report_sample;
    quads_watch = remember;
    bool ok = true;
    delivery = 3.5 / 120;
    int n = 0;
    while (n < 480 && display.maximumDrawableCount == 3) {
        const int checked = samples;
        if (!ready_frame(120) || (samples != checked && !delivered())) { ok = false; break; }
        // Three periods from callback arrival can be just under three from submission.
        if (samples == 1) delivery = 3.01 / 120;
        if (++n == 320) {
            expect(samples >= 2 && samples < 5, "a busy compositor is sampled sparsely");
            delivery = 2.5 / 120;
        }
    }
    expect(ok && n > 320, "a presentation three periods after the callback still needs the third surface");
    expect(n < 480 && display.maximumDrawableCount == 2, "prompt presentations let the player retire the extra surface");
    quads_sample = NULL;
    quads_watch = NULL;
}

// A compositor may never report a presentation, or report it after a hide.
// Neither case should hold a third surface through another quiet period.
static void (^late_report)(id<MTLDrawable>);
static double offered;
static void postpone(double submission, void (^report)(id<MTLDrawable>)) {
    offered = submission;
    late_report = report;
}

static void unanswered(bool hide) {
    clusters(120);
    quads_sample = postpone;
    quads_watch = remember;
    int left = 360;
    while (!late_report && --left) if (!ready_frame(120)) break;
    bool ok = late_report != nil;
    if (ok && hide) {
        ok = quads_trim(true, CACurrentMediaTime());
        Sample *item = [Sample new];
        item.presentedTime = offered + 3.5 / 120;
        late_report((id<MTLDrawable>)item);
        ok = delivered() && ok;
    }
    for (int i = 0; ok && i < 32 && display.maximumDrawableCount == 3; ++i) ok = ready_frame(120);
    expect(ok && display.maximumDrawableCount == 2,
           hide ? "a report from before a hide cannot delay recovery" : "recovery never waits for a missing presentation");
    late_report = nil;
    quads_sample = NULL;
    quads_watch = NULL;
}

// A compositor can still need three surfaces just as the player tries two.
// Hold the first request across many callbacks. Only a second distinct late
// surface should cut the trial short. Keep the layer active between draws.
static void crowded_again(void) {
    quads_watch = remember;
    const int before = built;
    bool held = true;
    for (int i = 0; i < 2; ++i) {
        for (int j = 0; j < (i ? 1 : 24); ++j) held &= !show(0);
        [display free];
        expect(show(0.5), "the released surface can carry the next picture");
        [finishing waitUntilCompleted];
        finishing = nil;
        if (!i) expect(display.maximumDrawableCount == 2, "one late request cannot undo the return to two");
    }
    quads_watch = NULL;
    expect(held && built == before + 2, "exactly one picture per released surface");
    expect(display.maximumDrawableCount == 3, "two consecutive late surfaces end a failed reduction promptly");
}

static void both_late(bool surface_first) {
    gate = [quads_card() newSharedEvent];
    quads_watch = hold;
    [display free];
    expect(show(0.5), "the combined stall holds one list");
    [display free];
    expect(show(0.5), "the combined stall holds the other list");
    quads_watch = NULL;
    quads_delays = (QuadDelays){0};
    const int before = built;
    __block int calls = 0;
    expect(quads_defer(display, DBL_MAX, ^{ ++calls; show(0); }), "a refresh can yield to both resources");
    if (surface_first) {
        const int waiting = released;
        [display free];
        for (int i = 0; i < 500 && released == waiting; ++i) CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.002, false);
        expect(released > waiting && !calls && quads_delays.list_misses && built == before,
               "a surface alone cannot reuse a busy GPU list");
        gate.signaledValue = 1;
    } else {
        gate.signaledValue = 1;
        for (int i = 0; i < 500 && !calls && !quads_delays.picture_misses; ++i)
            CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.002, false);
        expect(!calls && quads_delays.picture_misses && quads_delays.list_misses,
               "the GPU finishing alone cannot spend a refresh waiting for the display");
        [display free];
    }
    for (int i = 0; i < 500 && !calls; ++i) CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.002, false);
    expect(calls == 1 && built == before + 1, "the second resource delivers a single complete picture");
    expect(quads_delays.resumed == 1, "two late resources recover just one submission");
}

int main(int argc, char **argv) {
    @autoreleasepool {
        char error[512] = "expected artwork and a list";
        NSData *art = argc == 4 ? [NSData dataWithContentsOfFile:@(argv[1])] : nil;
        list = argc == 4 ? [NSData dataWithContentsOfFile:@(argv[2])] : nil;
        NSData *broken = argc == 4 ? [NSData dataWithContentsOfFile:@(argv[3])] : nil;
        if (!art || !list || !broken || !packet_prepare(art.bytes, (uint32_t)(art.length / 4), 64, 32, error)) {
            fprintf(stderr, "pacing: %s\n", error);
            return 1;
        }
        uint32_t original[64 * 32], again[64 * 32];
        expect(packet_present(list.bytes, original, error), "the initial artwork draws");
        *error = 0;
        expect(!packet_prepare(broken.bytes, (uint32_t)(broken.length / 4), 64, 32, error) && *error,
               "a broken last atlas page refuses the whole reload");
        expect(packet_present(list.bytes, again, error) && !memcmp(original, again, sizeof original),
               "the previous artwork still draws exactly after a refused reload");
        display = [Display layer];
        display.device = quads_card();
        display.maximumDrawableCount = 2;
        display.drawableSize = CGSizeMake(64, 32);

        expect(quads_deadline(0, 0.008, 0.010, true) > 0.010, "a late first callback still gets a startup budget");
        expect(quads_deadline(0, 0.008, 0.010, false) <= 0.010, "an overdue refresh only polls");
        expect(quads_deadline(0, 0.016, 0.015, false) == 0.016, "a late wake cannot extend the refresh");
        expect(quads_deadline(0, 0.008, 0, false) < 0.002 && quads_deadline(0, 0.016, 0, false) < 0.003,
               "a normal refresh leaves room for drawing and input at 120 and 60 Hz");
        expect(quads_deadline(0, 1.0 / 30, 0, false) == quads_deadline(0, 1.0 / 60, 0, false),
               "a slow display gets no longer a wait than a 60 Hz one");
        // Before any display submission the clock of the last one is zero.
        for (int hz = 30; hz <= 120; hz *= 2) {
            const double beat = 1.0 / hz;
            QuadWindow opening = quads_window(0, beat, true);
            expect(opening.earliest == 0 && opening.retry == 0, "opening or resuming keeps the startup allowance");
            QuadWindow next = quads_window(beat, 2 * beat, false);
            expect(next.earliest == beat, "an on-time picture starts immediately");
            expect(next.retry == 2 * beat - beat / 4, "a delayed surface can resume with a quarter of a refresh left");
            const double start = quads_window(beat / 4, beat * 1.25, false).earliest;
            expect(start > beat / 2 && start <= beat * 0.58, "a late submission leaves room before the next picture");
            expect(quads_window(0, beat, false).earliest == beat / 3, "the next picture keeps at least two thirds of its refresh");
        }
        expect(quads_window(1, 1, false).retry == 0, "a missing interval cannot schedule a retry");
        int shown = 0;
        for (int i = 0; i < 12; i++) { [display free]; shown += show(0.5); }
        expect(shown == 12, "every free picture is used");

        // Hide while a request for a drawable is outstanding, even with the command queue already idle.
        expect(!quads_trim(false, CACurrentMediaTime()), "a recently used queue stays warm");
        for (int i = 0; i < 500 && !quads_trim(true, CACurrentMediaTime()); ++i) usleep(1000);
        expect(quads_trim(true, CACurrentMediaTime()), "an idle queue can be trimmed");
        quads_ask(display);
        expect(!quads_trim(true, CACurrentMediaTime()), "a pending request keeps the layer attached");
        [display free];
        for (int i = 0; i < 500 && !quads_trim(true, CACurrentMediaTime()); ++i) usleep(1000);
        expect(quads_trim(true, CACurrentMediaTime()), "the layer can detach when the request returns");
        expect(!show(0.004), "a hidden picture is discarded before reopening");
        [display free];
        expect(show(0.5), "the next picture opens a fresh queue");

        const int taken_before = taken;
        [display free];
        quads_ask(display);
        for (int i = 0; taken == taken_before && i < 1000; i++) usleep(1000); // A long list.
        usleep(5000);
        expect(show(0), "a free picture is used even when the list took all the time");

        const int before_stall = built;
        quads_delays = (QuadDelays){0};
        const CFTimeInterval began = CACurrentMediaTime();
        const bool none = !show(0.004);
        expect(none && CACurrentMediaTime() - began < 0.5, "without a free picture the game goes on, long before the layer gives up");
        expect(quads_deadline(0, 0.016, 0, false) == 0, "another refresh never waits again for the same surface");
        for (int i = 0; i < 60; i++) show(0);
        expect(built == before_stall, "a stalled display never asks the game to build an unusable list");
        expect(quads_delays.picture_misses == 61 && !quads_delays.list_misses, "all attempts waited on the display");
        expect(packet_present(list.bytes, again, error) && !memcmp(original, again, sizeof original),
               "a capture can take the reserved list and draw exactly while the display is stalled");
        [display free];
        expect(show(0.5) && built == before_stall + 1, "one list is built when the picture arrives");
        expect(quads_deadline(0, 0.016, 0, false) > 0, "a fresh request has a budget again");

        const int before = taken;
        show(0);
        for (int i = 0; taken == before && i < 1000; i++) usleep(1000);
        display.drawableSize = CGSizeMake(128, 64);
        [display free];
        const int before_resize = built;
        const bool old = show(0.5);
        expect(built == before_resize, "a stale surface after a resize costs no new list");
        [display free];
        expect(!old && show(0.5), "a picture of the size before a resize is not");

        for (int i = 0; i < 200; i++) { if (i % 20 == 0) show(0); [display free]; show(0.5); }
        expect(display.maximumDrawableCount == 2, "a few missed refreshes do not need a third picture");
        for (int i = 0; i < 60; i++) show(0);
        [display free];
        show(0.5);
        expect(display.maximumDrawableCount == 2, "neither does one long stall");
        late_surfaces();
        list_then_surface(false);
        list_then_surface(true);
        quiet_display();
        clusters(30);
        clusters(60);
        clusters(120);
        steady_layer();
        unanswered(false);
        unanswered(true);
        for (int hz = 30; hz <= 120; hz *= 2) repeated_expiry(hz);
        repeated_expiry(80);
        repeated_expiry(90);
        quads_deadline(0, 1.0 / 60, 0, false);
        expired_surfaces();
        quiet_display();
        crowded_again();
        // Return to a quiet two-surface display for the independent blocking path.
        quiet_display();
        for (int i = 0; i < 20; i++) { show(0); [display free]; show(0.5); }
        expect(display.maximumDrawableCount == 3, "a game that misses every other refresh gets one");

        gate = [quads_card() newSharedEvent];
        quads_watch = hold;
        [display free];
        expect(show(0.5), "one list can be in flight");
        [display free];
        expect(show(0.5), "the second list overlaps the first");
        quads_watch = NULL;
        quads_delays = (QuadDelays){0};
        const int held = built;
        expect(!quads_trim(true, CACurrentMediaTime()), "the queue stays alive with both lists in flight");
        [display free];
        for (int i = 0; i < 60; ++i) show(0);
        expect(built == held && quads_delays.list_misses == 60 && !quads_delays.picture_misses,
               "a late GPU never hands the game a list it still reads");
        quads_delays = (QuadDelays){0};
        __block int draws = 0, newest = -1;
        __block bool main_thread = false;
        int deferred = 0;
        for (int i = 0; i < 60; ++i) {
            deferred += quads_defer(display, 0, ^{
                ++draws;
                newest = i;
                main_thread = [NSThread isMainThread];
            });
        }
        expect(deferred == 60 && !draws && quads_delays.list_misses == 60 && !quads_delays.picture_misses,
               "every refresh yields to a busy GPU without running a draw");
        expect(quads_deadline(0, 0.008, 0, false) == 0, "a busy list also exhausts the budget for this request");
        gate.signaledValue = 1;
        for (int i = 0; i < 500 && !draws; ++i) CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.002, false);
        expect(draws == 1 && newest == 59 && main_thread, "only the newest refresh can retry, on the main thread");
        expect(!quads_defer(display, 0, ^{ ++draws; }) && show(0.5) && built == held + 1,
               "a completed list is reusable with the pending surface");
        for (int i = 0; i < 500 && !quads_trim(true, CACurrentMediaTime()); ++i) usleep(1000);
        expect(quads_trim(true, CACurrentMediaTime()), "all reservations return after both kinds of stall");
        CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.01, false);
        expect(draws == 1, "a free list has no deferred draw and a second completion cannot retry twice");
        both_late(false);
        both_late(true);
        return wrong != 0;
    }
}
