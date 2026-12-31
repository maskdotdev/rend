// The pictures of a game's library on the Mac, see docs/drawing.md. Blood decides what lies on the card and where, and a thread opens the
// files. This keeps the card's memory and copies. All calls are on the main thread.
#pragma once
#include <stdbool.h>
#include <stdint.h>

// After packet_prepare. `world` is where the player keeps the game's own, also for later calls.
bool named_open(const void *world, char error[512]);
// Puts the places on the card into a list that the game just finished, for a layer of this many pixels.
bool named_settle(uint32_t *list, uint32_t words, uint32_t width, uint32_t height, char error[512]);
// Sends what fits into this refresh, before anything is drawn. `began` is when the first upload for it did, on the clock of
// CACurrentMediaTime. Returns whether a picture has to be drawn again.
bool named_fill(double began, char error[512]);
// Whether every picture that the game asked for has come or failed.
bool named_resting(void);
void named_close(void);
#ifdef REND_PREVIEW
// Like pieces_try and pieces_exchange.
const char *named_try(void *library, const void *world, uint32_t *list, uint32_t words);
bool named_exchange(char error[512]);
#endif
// How many pictures of the last list are missing, how many less sharp than they should be, and how many squares of the card are taken.
void named_told(uint32_t counts[3]);
