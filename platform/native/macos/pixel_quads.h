// The presenter for rend.Canvas. It also has the functions of pixel_packets.h, which draw a list away from the screen.
// Nothing in it needs a Mac, so an iPhone can share it. All calls are on the main thread.
#pragma once
#import <QuartzCore/CAMetalLayer.h>
#include "pixel_packets.h"

// Memory for the next list, which the graphics card later reads where it is. The list shown last stays intact. Returns
// null when the card still reads the other one after this many seconds.
uint32_t *quads_list(double seconds);
// Asks the layer for a free picture without waiting. Every quads_show needs this first, and what happens in between gives
// the answer time to arrive.
void quads_ask(CAMetalLayer *layer);
// Draws the list in the memory that quads_list gave last. False without an error means that the display kept every picture
// of the layer for this many seconds.
bool quads_show(CAMetalLayer *layer, double seconds, char error[512]);
// Where a picture of this shape lies on a screen of `across` by `down` pixels: left, top, width and height.
void quads_fit(uint32_t across, uint32_t down, uint32_t width, uint32_t height, uint32_t place[4]);
id<MTLDevice> quads_card(void);
#ifdef REND_QA
extern void (^quads_timed)(double seconds); // Hears how long the card worked on each picture, on a thread of its own.
extern double quads_waited; // Seconds spent waiting for the card or the display. The stopwatch sets it back.
#endif
