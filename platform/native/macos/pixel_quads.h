// The presenter for rend.Canvas. It also has the functions of pixel_packets.h, which draw a list away from the screen.
// Nothing in it needs a Mac, so an iPhone can share it. All calls are on the main thread.
#pragma once
#import <QuartzCore/CAMetalLayer.h>
#include "pixel_packets.h"

// Optionally start the device and shaders while the host opens the game.
// Only packet_prepare or packet_close may follow until that work is joined.
void quads_start(void);

// Memory for the next list, which the graphics card later reads where it is. The list shown last stays intact. Returns
// null when the card still reads the other one after this many seconds.
uint32_t *quads_list(double seconds);
// Release an idle Metal queue without disturbing the last picture or a list still in use.
// A hidden window may trim immediately. A static visible view keeps the queue warm briefly.
// Returns true when no work is outstanding and the host may release its drawables.
bool quads_trim(bool hidden, double now);
// Asks the layer for a free picture without waiting. Every quads_show needs this first, and what happens in between gives
// the answer time to arrive.
void quads_ask(CAMetalLayer *layer);
// Draws the list in the memory that quads_list gave last. False without an error means that the display kept every picture
// of the layer for this many seconds.
bool quads_show(CAMetalLayer *layer, double seconds, char error[512]);
// Where a picture of this shape lies on a screen of `across` by `down` pixels: left, top, width and height.
void quads_fit(uint32_t across, uint32_t down, uint32_t width, uint32_t height, uint32_t place[4]);
id<MTLDevice> quads_card(void);
#ifdef REND_TRIAL
// One requested receipt, delivered on the main thread. A dropped drawable supplies no pixels.
extern void (*quads_receipt)(const uint32_t *bgra, size_t count);
#endif
#ifdef REND_QA
@protocol MTLTexture;
// A completed logical-size BGRA picture. The caller controls its lifetime.
id<MTLTexture> quads_snapshot(const uint32_t *frame, char error[512]);
extern void (^quads_timed)(double seconds); // Hears how long the card worked on each picture, on a thread of its own.
extern double quads_waited; // Seconds spent waiting for the card or the display. The stopwatch sets it back.
#endif
