// The presenter for rend.Canvas. It also has the functions of pixel_packets.h, which draw a list away from the screen.
// Nothing in it needs a Mac, so an iPhone can share it. All calls are on the main thread.
#pragma once
#import <QuartzCore/CAMetalLayer.h>
#include "pixel_packets.h"

// Optionally start the device and shaders while the host opens the game.
// Only packet_prepare or packet_close may follow until that work is joined.
void quads_start(void);

// Request the next display surface ahead of time during animation. At most one request is outstanding.
void quads_ask(CAMetalLayer *layer);
// One budget for both resources. If the last refresh already waited for this request, only poll.
double quads_deadline(double timestamp, double target, double arrived, bool first);
// Space a new picture after the previous submission. A zero retry time keeps the startup wait.
typedef struct { double earliest, retry; } QuadWindow;
QuadWindow quads_window(double timestamp, double target, bool first);
// Reserve a list. A positive surface deadline also asks for an asynchronous surface check. Only the latest
// draw can run on the main thread, and it must still check its deadline. False means try the picture now.
bool quads_defer(CAMetalLayer *layer, double surface_deadline, dispatch_block_t draw);
// Reserve a writable list and a matching surface together. Both share the same timeout. A null return leaves the
// previous picture intact. Pass nil for a capture, which needs only a list. Finish a screen list with quads_show.
uint32_t *quads_list(CAMetalLayer *layer, double seconds);
bool quads_show(char error[512]);
@protocol MTLTexture, MTLCommandBuffer;
#ifdef REND_PIECES
// What a game paints while it plays, see pixel_pieces.m. `soft` is nil unless the game has something beside its colors.
bool quads_stacks(id<MTLTexture> colors, id<MTLTexture> soft, char error[512]);
#endif
#ifdef REND_LIBRARY
// The pictures of a library, see pixel_named.m.
void quads_library(id<MTLTexture> stack);
#endif
#if defined(REND_PIECES) || defined(REND_LIBRARY)
#include <stdatomic.h>
// Work of the card that comes before the next picture. Commit it, or the queue is never released. If the card fails to do it, `spoiled`
// becomes true on another thread.
id<MTLCommandBuffer> quads_aside(atomic_bool *spoiled, char error[512]);
#endif
// Release an idle Metal queue without disturbing the last picture or a list still in use.
// A hidden window may trim immediately. A static visible view keeps the queue warm briefly.
// Returns true when no work is outstanding and the host may release its drawables.
bool quads_trim(bool hidden, double now);
// Where a picture of this shape lies on a screen of `across` by `down` pixels: left, top, width and height.
void quads_fit(uint32_t across, uint32_t down, uint32_t width, uint32_t height, uint32_t place[4]);
id<MTLDevice> quads_card(void);
#ifdef REND_PREVIEW
// The size of the next picture away from the screen. The project's own is the usual one.
void quads_away(uint32_t width, uint32_t height);
#endif
#ifdef REND_TRIAL
// One requested receipt, delivered on the main thread. A dropped drawable supplies no pixels.
extern void (*quads_receipt)(const uint32_t *bgra, size_t count);
#endif
#ifdef REND_QA
// A completed logical-size BGRA picture. The caller controls its lifetime.
id<MTLTexture> quads_snapshot(const uint32_t *frame, char error[512]);
extern void (^quads_timed)(double seconds); // Hears how long the card worked on each picture, on a thread of its own.
extern void (*quads_watch)(id<MTLCommandBuffer>, id<CAMetalDrawable>); // Just before a display submission.
// A controlled presentation timestamp for the surface policy test.
extern void (*quads_sample)(double submission, void (^report)(id<MTLDrawable>));
extern double quads_waited; // Seconds spent waiting for the card or the display. The stopwatch sets it back.
typedef struct {
    double list, longest; // The longest single wait can be much shorter than the sum over several refreshes.
    unsigned list_misses, picture_misses, picture_checks, resumed;
} QuadDelays;
extern QuadDelays quads_delays;
extern unsigned quads_masked; // Panels drawn first in the stencil pass.
#endif
