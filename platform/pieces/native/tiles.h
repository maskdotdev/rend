// Brings the tiles of a server to the painters of a player without a browser, as bringTiles in platform/web/pictures.mjs does
// for a page. The desk decides which of them come, stay and go. All calls are on the thread of the host.
#pragma once
#include "painters.h"

typedef struct { const char *address; uint32_t most; } TileSource; // {z}, {x} and {y} stand in the address. `most` counts bytes.

// `how` is what rend_desk_arrived takes. `said` has a line for the log when it differs from the one before, and stays until the next call.
typedef struct { uint32_t ticket, size, how; const char *said; } TileNews;

// `wake` is called from another thread when the first of some tiles has come.
bool tiles_open(const TileSource *sources, unsigned count, void (*wake)(void));
bool tiles_fetch(uint32_t ticket, uint32_t source, uint32_t z, uint32_t x, uint32_t y);
void tiles_forget(uint32_t ticket);
bool tiles_heard(TileNews *news);
// The bytes of these tiles in the same order. They stay until the painter gives them back, also when the desk forgets them.
bool tiles_lend(unsigned painter, const uint32_t *tickets, unsigned count, PainterTile *out);
void tiles_return(unsigned painter);
void tiles_close(void);
