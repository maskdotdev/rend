#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "project.h"

#if REND_CUES
// The game owns the cue buffer until pixel_audio_stop returns.
// Pass a zero mask to silence playing voices.
void pixel_audio_start(const uint32_t *art, size_t count);
void pixel_audio_play(uint32_t mask);
void pixel_audio_stop(void);
void pixel_audio_set_paused(bool paused);
#else
static inline void pixel_audio_start(const uint32_t *art, size_t count) { (void)art; (void)count; }
static inline void pixel_audio_play(uint32_t mask) { (void)mask; }
static inline void pixel_audio_stop(void) {}
static inline void pixel_audio_set_paused(bool paused) { (void)paused; }
#endif

// Bits 0-15 are the buttons of a standard gamepad in the browser's order.
// The left stick follows as left, right, up and down.
enum { PAD_BUTTONS = 16, PAD_STICK = 16, PADS = 4 };
#if REND_PAD
uint32_t pixel_pad(void);
#else
static inline uint32_t pixel_pad(void) { return 0; }
#endif
#ifdef REND_AXES
// A pad's left and right stick, to the right and down from -32767 to 32767, then both triggers from 0. False while all of them rest,
// as in a free slot.
bool pixel_pad_axes(int slot, int32_t axes[6]);
#endif
