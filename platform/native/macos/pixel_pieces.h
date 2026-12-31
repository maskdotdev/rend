// Painted pieces of a game on the Mac, see docs/drawing.md. Blood decides what is painted, where it lies on the card and how much
// goes there in a frame. This keeps the card's memory and hands the work around. All calls are on the main thread.
#pragma once
#include <stdbool.h>
#include <stdint.h>

// After packet_prepare. `world` is where the player keeps the game's own, also for later calls.
bool pieces_open(const void *world, char error[512]);
// Puts the places on the card into a list that the game just finished.
bool pieces_settle(uint32_t *list, uint32_t words, char error[512]);
#ifdef REND_PIECES_COVERS
// Takes out of that list what only stands in for pieces and what nobody would see in a picture whose stage has exactly this many pixels.
// 0 by 0 keeps everything. Call it for every picture that is drawn.
bool pieces_cover(uint32_t *list, uint32_t words, uint32_t across, uint32_t down, char error[512]);
#endif
// Sends what fits into this refresh, before anything is drawn. Returns whether a picture has to be drawn again.
bool pieces_fill(double now, char error[512]);
void pieces_close(void);
#ifdef REND_PREVIEW
// Whether the game in `library`, which dlopen gave, can order all pieces of this list, which it drew of `world`. Nothing is painted. The
// answer is NULL or the name of the function that could not. The world and the list have to be copies.
const char *pieces_try(void *library, const void *world, uint32_t *list, uint32_t words);
// Begins anew with the last game that could, after packet_prepare.
bool pieces_exchange(char error[512]);
#endif
// How many pieces of the last list show nothing, how many are not finished, and how many cells are taken.
void pieces_told(uint32_t counts[3]);
#ifdef REND_PIECES_WATCHED // For tests: nothing is being painted or on its way to the card.
bool pieces_idle(void);
#endif
