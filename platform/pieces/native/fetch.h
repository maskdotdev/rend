// What a system does to bring one address. tiles.c has the rules and starts the fetches from the thread of its host.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

enum {
    FETCH_SECONDS = 30, // for a whole answer
    FETCH_REFUSAL = 65536, // Bytes. A refusal is read to its end as well if it has no more, which leaves the connection to the next tile.
};

typedef struct Tile Tile;

bool fetch_open(void);
// Brings an address and follows where the server sends it, but never to an address that is less safe. It calls tile_end once.
void fetch_start(Tile *tile, uint32_t ticket, const char *address);
// The fetch ends soon, or has ended meanwhile.
void fetch_stop(uint32_t ticket);
// Every fetch has ended when this returns.
void fetch_close(void);

// For the system's side, from any thread. Only the body of a 200 is added. False when it is more than a tile may have, and then
// the rest need not come.
bool tile_add(Tile *tile, const void *bytes, size_t size);
// `status` is what the server said, or 0 if its answer did not come or not whole. The tile is gone after this, which takes no time.
void tile_end(Tile *tile, int status);
